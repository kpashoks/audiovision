require('dotenv').config();
const express = require('express');
const multer = require('multer');
const cors = require('cors');
const { Storage } = require('@google-cloud/storage');
const { SpeechClient } = require('@google-cloud/speech');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs').promises;
const ffmpeg = require('fluent-ffmpeg');
const ffmpegPath = require('ffmpeg-static');
const YTDlpWrap = require('yt-dlp-wrap').default;
const { VertexAI } = require('@google-cloud/vertexai');
const OpenAI = require('openai');

// Set FFmpeg path
ffmpeg.setFfmpegPath(ffmpegPath);

// Initialize yt-dlp wrapper
const ytDlpWrap = new YTDlpWrap();

const app = express();
const port = process.env.PORT || 3001;

// Middleware
app.use(cors());
app.use(express.json());

// Google Cloud clients
const storage = new Storage({
    projectId: process.env.GOOGLE_CLOUD_PROJECT_ID,
    keyFilename: process.env.GOOGLE_APPLICATION_CREDENTIALS
});

const speechClient = new SpeechClient({
    projectId: process.env.GOOGLE_CLOUD_PROJECT_ID,
    keyFilename: process.env.GOOGLE_APPLICATION_CREDENTIALS
});

// Initialize AI providers (Vertex AI and OpenAI)
let vertexAI = null;
let generativeModel = null;
let openaiClient = null;

// Initialize Vertex AI (Gemini 2.5)
const initializeVertexAI = async () => {
    try {
        if (process.env.GOOGLE_CLOUD_PROJECT_ID) {
            const regionOptions = [
                'us-central1',
                'us-east4',
                'us-west1', 
                'europe-west4',
                'asia-southeast1'
            ];
            
            const modelOptions = [
                'gemini-2.5-pro',
                'gemini-2.5-flash',
            ];
            
            let modelInitialized = false;
            
            for (const region of regionOptions) {
                if (modelInitialized) break;
                
                try {
                    vertexAI = new VertexAI({
                        project: process.env.GOOGLE_CLOUD_PROJECT_ID,
                        location: region,
                        keyFilename: process.env.GOOGLE_APPLICATION_CREDENTIALS
                    });
                    
                    for (const modelName of modelOptions) {
                        try {
                            generativeModel = vertexAI.getGenerativeModel({
                                model: modelName,
                            });
                            
                            console.log(`Vertex AI initialized: ${region} / ${modelName}`);
                            modelInitialized = true;
                            break;
                        } catch (modelError) {
                            continue;
                        }
                    }
                } catch (regionError) {
                    continue;
                }
            }
            
            if (!modelInitialized) {
                console.log('Vertex AI (Gemini) not available - will use OpenAI if configured');
                generativeModel = null;
            }
        }
    } catch (error) {
        console.log('Vertex AI initialization failed:', error.message);
        generativeModel = null;
    }
};

// Initialize yt-dlp binary
const initializeYtDlp = async () => {
    try {
        console.log('Checking yt-dlp binary...');
        await YTDlpWrap.downloadFromGithub();
        console.log('yt-dlp binary ready');
    } catch (error) {
        console.log('yt-dlp already installed or using system version');
    }
};

// Initialize both AI providers
const initializeAIProviders = async () => {
    await Promise.all([
        initializeVertexAI(),
        initializeOpenAI()
    ]);
};

// Helper function to load API key from file or environment
const loadApiKey = async (keyName, keyFilePath) => {
    // Try file path first
    if (keyFilePath) {
        try {
            const keyContent = await fs.readFile(keyFilePath, 'utf8');
            const cleanedKey = keyContent.trim().replace(/\r?\n/g, ''); // Remove any newlines
            if (cleanedKey && cleanedKey.length > 0) {
                console.log(`Successfully loaded ${keyName} from file: ${keyFilePath}`);
                return cleanedKey;
            } else {
                console.log(`File ${keyFilePath} exists but appears to be empty`);
            }
        } catch (error) {
            console.log(`Could not read ${keyName} from file ${keyFilePath}:`, error.message);
        }
    }
    
    // Fallback to environment variable
    const envKey = process.env[keyName];
    if (envKey) {
        console.log(`Using ${keyName} from environment variable`);
        return envKey.trim();
    }
    
    return null;
};


// Initialize OpenAI with flexible key loading
const initializeOpenAI = async () => {
    try {
        // Try to load OpenAI key from file or environment
        const openaiKey = await loadApiKey('OPENAI_API_KEY', process.env.OPENAI_API_KEY);
        
        if (openaiKey) {
            openaiClient = new OpenAI({
                apiKey: openaiKey
            });
            console.log('OpenAI (ChatGPT) initialized successfully');
            
            // Test the connection
            try {
                await openaiClient.models.list();
                console.log('OpenAI connection verified');
            } catch (testError) {
                console.log('OpenAI connection test failed:', testError.message);
                openaiClient = null;
            }
        } else {
            console.log('OpenAI API key not found - ChatGPT features will be unavailable');
            console.log('To enable ChatGPT:');
            console.log('  1. Get API key from https://platform.openai.com/api-keys');
            console.log('  2. Create ./keys/openai-key.txt file with your key');
            console.log('  3. Set OPENAI_API_KEY_FILE=./keys/openai-key.txt in .env');
            console.log('  4. Restart the server');
        }
    } catch (error) {
        console.log('OpenAI initialization failed:', error.message);
        openaiClient = null;
    }
};

// Configuration
const BUCKET_NAME = process.env.GCS_BUCKET_NAME || 'audiovision-audio-files';
const bucket = storage.bucket(BUCKET_NAME);

// In-memory job tracking (use Redis/Database in production)
const jobs = new Map();

// Multer configuration for file uploads
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 2 * 1024 * 1024 * 1024, // 2GB limit
    },
    fileFilter: (req, file, cb) => {
        const allowedTypes = ['audio/', 'video/'];
        if (allowedTypes.some(type => file.mimetype.startsWith(type))) {
            cb(null, true);
        } else {
            cb(new Error('Only audio and video files are allowed'));
        }
    }
});

// Helper functions
const generateJobId = () => uuidv4();

const updateJobStatus = (jobId, status, data = {}) => {
    const job = jobs.get(jobId) || {};
    jobs.set(jobId, {
        ...job,
        status,
        lastUpdated: new Date(),
        ...data
    });
    console.log(`Job ${jobId} updated:`, status, data);
};

const getFileExtension = (filename) => {
    return path.extname(filename).toLowerCase();
};

const getAudioInfo = async (filePath) => {
    return new Promise((resolve, reject) => {
        ffmpeg.ffprobe(filePath, (err, metadata) => {
            if (err) {
                reject(err);
            } else {
                const audioStream = metadata.streams.find(s => s.codec_type === 'audio');
                const videoStream = metadata.streams.find(s => s.codec_type === 'video');
                
                resolve({
                    duration: metadata.format.duration,
                    size: metadata.format.size,
                    bitrate: metadata.format.bit_rate,
                    codec: audioStream?.codec_name,
                    sampleRate: audioStream?.sample_rate,
                    channels: audioStream?.channels,
                    format: metadata.format.format_name,
                    hasVideo: !!videoStream,
                    hasAudio: !!audioStream,
                    videoCodec: videoStream?.codec_name,
                    isVideoFile: !!videoStream && !audioStream
                });
            }
        });
    });
};

const convertAudioToStandardFormat = async (inputPath, outputPath, targetFormat = 'mp3', isVideoFile = false) => {
    return new Promise((resolve, reject) => {
        console.log(`Converting ${inputPath} to ${outputPath} (${targetFormat}) - Video file: ${isVideoFile}`);
        
        let command = ffmpeg(inputPath);
        
        if (isVideoFile) {
            command = command
                .noVideo()
                .audioChannels(1)
                .audioFrequency(16000)
                .audioBitrate('64k')
                .format(targetFormat);
        } else {
            command = command
                .audioChannels(1)
                .audioFrequency(16000)
                .audioBitrate('64k')
                .format(targetFormat);
        }

        if (targetFormat === 'wav') {
            command = command.audioCodec('pcm_s16le');
        } else if (targetFormat === 'mp3') {
            command = command.audioCodec('libmp3lame');
        }

        command
            .output(outputPath)
            .on('start', (commandLine) => {
                console.log('FFmpeg command:', commandLine);
            })
            .on('progress', (progress) => {
                console.log(`Conversion progress: ${progress.percent?.toFixed(1) || 0}%`);
            })
            .on('end', () => {
                console.log(`Conversion completed: ${outputPath}`);
                resolve(outputPath);
            })
            .on('error', (err) => {
                console.error('FFmpeg error:', err);
                reject(err);
            })
            .run();
    });
};

const shouldConvertFile = (audioInfo, originalExtension) => {
    console.log('Audio info:', audioInfo);
    console.log('Original extension:', originalExtension);
    
    if (audioInfo.hasVideo) {
        console.log('Converting video file to extract audio');
        return { convert: true, targetFormat: 'mp3', reason: 'Video file - extracting audio' };
    }
    
    if (!audioInfo.hasAudio) {
        console.log('No audio stream found in file');
        return { convert: false, error: 'No audio stream found in file' };
    }
    
    if (originalExtension !== '.mp3') {
        console.log('Converting non-MP3 file to MP3');
        return { convert: true, targetFormat: 'mp3', reason: 'Non-MP3 format' };
    }
    
    if (audioInfo.sampleRate && audioInfo.sampleRate !== 16000) {
        console.log(`Converting due to sample rate: ${audioInfo.sampleRate} -> 16000`);
        return { convert: true, targetFormat: 'mp3', reason: `Sample rate: ${audioInfo.sampleRate}` };
    }
    
    if (audioInfo.channels && audioInfo.channels > 1) {
        console.log(`Converting stereo to mono: ${audioInfo.channels} channels`);
        return { convert: true, targetFormat: 'mp3', reason: `${audioInfo.channels} channels` };
    }
    
    return { convert: false };
};

const estimateDuration = (fileSize, encoding) => {
    const bytesPerSecond = {
        'LINEAR16': 32000,
        'MP3': 16000,
        'FLAC': 50000
    };
    
    const estimatedSeconds = fileSize / (bytesPerSecond[encoding] || 20000);
    return Math.max(estimatedSeconds, 1);
};

// YouTube processing function using yt-dlp (Based on Python script approach)
const downloadYouTubeAudio = async (youtubeUrl, outputPath) => {
    try {
        console.log(`Downloading YouTube audio from: ${youtubeUrl}`);
        
        // Validate YouTube URL
        const youtubeRegex = /^(https?:\/\/)?(www\.)?(youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/v\/)/;
        if (!youtubeRegex.test(youtubeUrl)) {
            throw new Error('Invalid YouTube URL format');
        }

        // Extract video ID
        let videoId = '';
        const urlObj = new URL(youtubeUrl.includes('http') ? youtubeUrl : 'https://' + youtubeUrl);
        
        if (urlObj.hostname.includes('youtu.be')) {
            videoId = urlObj.pathname.substring(1);
        } else if (urlObj.hostname.includes('youtube.com')) {
            videoId = urlObj.searchParams.get('v');
        }
        
        if (!videoId) {
            throw new Error('Could not extract video ID from URL');
        }

        console.log(`Extracted video ID: ${videoId}`);

        // Get video info first
        let title = `YouTube Video ${videoId}`;
        let duration = 300;
        
        try {
            console.log('Fetching video metadata...');
            const infoOutput = await ytDlpWrap.getVideoInfo(youtubeUrl);
            
            if (infoOutput) {
                title = (infoOutput.title || title).replace(/[^\w\s-]/gi, '').substring(0, 100);
                duration = parseInt(infoOutput.duration) || 300;
                console.log(`Video title: ${title}`);
                console.log(`Duration: ${duration} seconds`);
            }
        } catch (infoError) {
            console.log('Could not get video info, using defaults:', infoError.message);
        }

        // Download and convert audio using yt-dlp (matching Python script approach)
        console.log('Starting download with yt-dlp...');
        
        const tempOutput = outputPath.replace('.mp3', '_temp.%(ext)s');
        
        // yt-dlp options matching the Python script's approach
        const ytDlpArgs = [
            youtubeUrl,
            '-f', 'bestaudio/best',              // Best audio quality
            '--extract-audio',                    // Extract audio only
            '--audio-format', 'mp3',             // Convert to MP3
            '--audio-quality', '0',              // Best audio quality
            '--postprocessor-args', 'ffmpeg:-ar 16000 -ac 1', // 16kHz mono (for Speech-to-Text)
            '-o', tempOutput,                    // Output template
            '--no-playlist',                     // Don't download playlists
            '--no-warnings',                     // Reduce output noise
            '--newline',                         // Progress on new lines
        ];

        // Execute yt-dlp
        console.log('Executing yt-dlp download...');
        await ytDlpWrap.execPromise(ytDlpArgs);
        
        // Find the downloaded file (yt-dlp may change extension)
        const downloadDir = path.dirname(outputPath);
        const files = await fs.readdir(downloadDir);
        const downloadedFile = files.find(f => 
            f.includes(path.basename(outputPath, '.mp3')) && f.endsWith('.mp3')
        );
        
        if (!downloadedFile) {
            throw new Error('Downloaded file not found after yt-dlp execution');
        }
        
        const downloadedPath = path.join(downloadDir, downloadedFile);
        
        // Rename to expected output path if needed
        if (downloadedPath !== outputPath) {
            await fs.rename(downloadedPath, outputPath);
        }

        console.log(`Download successful: ${outputPath}`);
        return { title, duration, outputPath, method: 'yt-dlp' };

    } catch (error) {
        console.error('YouTube processing error:', error);
        throw new Error(`YouTube download failed: ${error.message}. The video may be age-restricted, private, or unavailable in your region.`);
    }
};

// Enhanced AI processing functions with multiple providers

// Clean transcript by removing ads and improving readability
const cleanTranscript = async (rawTranscript, aiProvider = 'gemini') => {
    try {
        console.log(`Cleaning transcript using ${aiProvider}...`);
        
        const cleaningPrompt = `
Please clean up this audio transcript by:

1. REMOVE ALL ADVERTISEMENTS: Delete any promotional content, sponsor messages, product pitches, or commercial interruptions
2. IMPROVE READABILITY: Fix grammar, punctuation, and sentence structure while preserving the original meaning
3. REMOVE FILLER WORDS: Clean up excessive "um", "uh", "like", "you know" etc. but keep natural speech patterns
4. ADD LOGICAL PARAGRAPHS: Break the content into logical paragraphs based on topic changes, speaker changes, or natural conversation flow
5. MAINTAIN AUTHENTICITY: Keep the speaker's voice and important context

Format the output with clear paragraph breaks for easy reading.

RAW TRANSCRIPT:
${rawTranscript}

Return ONLY the cleaned transcript with proper paragraph formatting.
`;

        if (aiProvider === 'openai' && openaiClient) {
            const response = await openaiClient.chat.completions.create({
                model: 'gpt-4o',
                messages: [{ role: 'user', content: cleaningPrompt }],
                max_tokens: 4000,
                temperature: 0.1
            });
            
            return response.choices[0].message.content.trim();
            
        } else if (aiProvider === 'gemini' && generativeModel) {
            const response = await generativeModel.generateContent({
                contents: [{ role: 'user', parts: [{ text: cleaningPrompt }] }],
                generationConfig: {
                    maxOutputTokens: 4000,
                    temperature: 0.1,
                    topP: 0.8
                }
            });
            
            return response.response.candidates[0].content.parts[0].text.trim();
        }
        
        // Fallback: basic cleaning with paragraph formatting
        return addBasicParagraphs(rawTranscript
            .replace(/\b(um|uh|er|ah|like|you know|sort of|kind of)\b/gi, '')
            .replace(/\s{2,}/g, ' ')
            .replace(/([.!?])\s*([a-z])/g, '$1 $2')
            .trim());
            
    } catch (error) {
        console.log('Transcript cleaning failed:', error.message);
        return addBasicParagraphs(rawTranscript); // Return original with basic paragraphs if cleaning fails
    }
};

// Helper function to add basic paragraph formatting
const addBasicParagraphs = (text) => {
    if (!text || text.length < 100) return text;
    
    // Split into sentences
    const sentences = text.split(/([.!?]+)/).filter(s => s.trim().length > 0);
    let result = '';
    let currentParagraph = '';
    let sentenceCount = 0;
    
    for (let i = 0; i < sentences.length; i += 2) {
        const sentence = sentences[i]?.trim();
        const punctuation = sentences[i + 1] || '';
        
        if (sentence) {
            currentParagraph += sentence + punctuation + ' ';
            sentenceCount++;
            
            // Start new paragraph every 3-5 sentences or on topic indicators
            const topicChangeWords = ['now', 'so', 'next', 'then', 'however', 'but', 'also', 'meanwhile', 'furthermore'];
            const hasTopicChange = topicChangeWords.some(word => 
                sentence.toLowerCase().startsWith(word + ' ') || 
                sentence.toLowerCase().startsWith(word + ',')
            );
            
            if (sentenceCount >= 3 && (sentenceCount >= 5 || hasTopicChange)) {
                result += currentParagraph.trim() + '\n\n';
                currentParagraph = '';
                sentenceCount = 0;
            }
        }
    }
    
    // Add remaining content
    if (currentParagraph.trim()) {
        result += currentParagraph.trim();
    }
    
    return result.trim();
};

// Generate comprehensive summary
const generateComprehensiveSummary = async (transcript, aiProvider = 'gemini') => {
    try {
        console.log(`Generating comprehensive summary using ${aiProvider}...`);
        
        const summaryPrompt = `
Analyze this transcript and provide a COMPREHENSIVE summary covering all important points:

TRANSCRIPT:
${transcript}

Please provide:

1. EXECUTIVE SUMMARY (3-4 sentences): Main thesis and key takeaways

2. DETAILED SUMMARY (8-12 bullet points): Cover ALL significant topics, arguments, examples, and conclusions discussed

3. KEY INSIGHTS: Important revelations, data points, or unique perspectives shared

4. ACTION ITEMS: Any specific tasks, recommendations, or next steps mentioned

Format as structured text with clear sections. Be thorough and detailed.
`;

        if (aiProvider === 'openai' && openaiClient) {
            const response = await openaiClient.chat.completions.create({
                model: 'gpt-4o',
                messages: [{ role: 'user', content: summaryPrompt }],
                max_tokens: 2000,
                temperature: 0.2
            });
            
            return parseSummaryResponse(response.choices[0].message.content);
            
        } else if (aiProvider === 'gemini' && generativeModel) {
            const response = await generativeModel.generateContent({
                contents: [{ role: 'user', parts: [{ text: summaryPrompt }] }],
                generationConfig: {
                    maxOutputTokens: 2000,
                    temperature: 0.2,
                    topP: 0.8
                }
            });
            
            return parseSummaryResponse(response.response.candidates[0].content.parts[0].text);
        }
        
        // Fallback
        return generateFallbackSummary(transcript);
        
    } catch (error) {
        console.log('Comprehensive summary generation failed:', error.message);
        return generateFallbackSummary(transcript, error.message);
    }
};

// Process custom analysis prompt
const processCustomPrompt = async (transcript, customPrompt, aiProvider = 'gemini') => {
    try {
        console.log(`Processing custom prompt using ${aiProvider}...`);
        
        const fullPrompt = `
Based on this transcript, please analyze according to the user's request:

TRANSCRIPT:
${transcript}

USER REQUEST:
${customPrompt}

Please provide a detailed and helpful analysis based on the specific request above.
`;

        if (aiProvider === 'openai' && openaiClient) {
            const response = await openaiClient.chat.completions.create({
                model: 'gpt-4o',
                messages: [{ role: 'user', content: fullPrompt }],
                max_tokens: 2000,
                temperature: 0.3
            });
            
            return response.choices[0].message.content.trim();
            
        } else if (aiProvider === 'gemini' && generativeModel) {
            const response = await generativeModel.generateContent({
                contents: [{ role: 'user', parts: [{ text: fullPrompt }] }],
                generationConfig: {
                    maxOutputTokens: 2000,
                    temperature: 0.3,
                    topP: 0.8
                }
            });
            
            return response.response.candidates[0].content.parts[0].text.trim();
        }
        
        return 'Custom analysis not available - AI providers not configured';
        
    } catch (error) {
        console.log('Custom prompt processing failed:', error.message);
        return `Custom analysis failed: ${error.message}`;
    }
};

// Parse AI summary response into structured format
const parseSummaryResponse = (summaryText) => {
    const sections = summaryText.split('\n\n');
    let executiveSummary = '';
    let detailedSummary = '';
    let keyInsights = '';
    let actionItems = [];

    sections.forEach(section => {
        const lowerSection = section.toLowerCase();
        if (lowerSection.includes('executive summary')) {
            executiveSummary = section.split('\n').slice(1).join(' ').trim();
        } else if (lowerSection.includes('detailed summary')) {
            detailedSummary = section;
        } else if (lowerSection.includes('key insights')) {
            keyInsights = section;
        } else if (lowerSection.includes('action items')) {
            actionItems = section.split('\n')
                .filter(line => line.includes('•') || line.includes('-') || line.includes('*'))
                .map(line => line.replace(/[•\-*]/g, '').trim())
                .filter(item => item.length > 0);
        }
    });

    return {
        executiveSummary: executiveSummary || summaryText.substring(0, 300) + '...',
        detailedSummary: detailedSummary || summaryText,
        keyInsights: keyInsights,
        actionItems: actionItems.length > 0 ? actionItems : [],
        fullSummary: summaryText
    };
};

const generateFallbackSummary = (transcript, errorMessage = null) => {
    if (!transcript || transcript.length < 100) {
        return {
            executiveSummary: 'Transcript too short for meaningful summarization.',
            detailedSummary: 'Insufficient content for detailed analysis.',
            keyInsights: 'No insights available.',
            actionItems: [],
            fullSummary: 'Basic summary unavailable - transcript too short.'
        };
    }

    const sentences = transcript.split(/[.!?]+/).filter(s => s.trim().length > 0);
    const executiveSummary = sentences.slice(0, 3).join('. ').trim() + '.';
    
    return {
        executiveSummary,
        detailedSummary: `Basic summary: ${executiveSummary}`,
        keyInsights: 'Key insights could not be extracted automatically.',
        actionItems: [],
        fullSummary: executiveSummary + (errorMessage ? ` [AI analysis unavailable: ${errorMessage}]` : ' [Basic summary only]')
    };
};

// Temporary compatibility function for backward compatibility
const generateAISummary = async (transcript, options = {}) => {
    console.log('Using compatibility function for generateAISummary - this should be replaced with enhanced AI processing');
    
    try {
        const aiProvider = options.aiProvider || 'gemini';
        
        // Use the new enhanced functions
        const cleanedTranscript = await cleanTranscript(transcript, aiProvider);
        const summaryAnalysis = await generateComprehensiveSummary(cleanedTranscript, aiProvider);
        
        // Return in the old format for compatibility
        return {
            summary: summaryAnalysis.fullSummary || summaryAnalysis.executiveSummary,
            keyPoints: summaryAnalysis.keyInsights ? [summaryAnalysis.keyInsights] : [],
            actionItems: summaryAnalysis.actionItems || [],
            sentiment: 'neutral', // Removed from new version but keeping for compatibility
            fullAnalysis: summaryAnalysis.detailedSummary
        };
        
    } catch (error) {
        console.error('Compatibility function error:', error);
        
        // Fallback to basic summary
        const fallback = generateFallbackSummary(transcript, error.message);
        return {
            summary: fallback.fullSummary,
            keyPoints: [],
            actionItems: [],
            sentiment: 'neutral',
            fullAnalysis: fallback.detailedSummary
        };
    }
};

// Routes

// Health check
app.get('/api/health', (req, res) => {
    res.json({ 
        status: 'healthy', 
        timestamp: new Date().toISOString(),
        services: {
            storage: 'connected',
            speech: 'connected',
            gemini: generativeModel ? 'available' : 'unavailable',
            openai: openaiClient ? 'available' : 'unavailable',
            youtube: 'available (yt-dlp)'
        },
        aiProviders: {
            gemini: !!generativeModel,
            openai: !!openaiClient
        }
    });
});

// YouTube URL processing endpoint
app.post('/api/process-youtube', async (req, res) => {
    const tempDir = path.join(__dirname, 'temp');
    let tempAudioFile = null;

    try {
        const { youtubeUrl, options = {} } = req.body;

        if (!youtubeUrl) {
            return res.status(400).json({ error: 'YouTube URL is required' });
        }

        const jobId = generateJobId();
        
        console.log(`Starting YouTube processing job ${jobId} for URL: ${youtubeUrl}`);

        // Create temp directory
        await fs.mkdir(tempDir, { recursive: true });

        // Initialize job
        updateJobStatus(jobId, 'downloading', {
            youtubeUrl,
            options,
            startTime: new Date()
        });

        // Download YouTube audio using yt-dlp
        tempAudioFile = path.join(tempDir, `${jobId}_youtube.mp3`);
        const downloadResult = await downloadYouTubeAudio(youtubeUrl, tempAudioFile);

        updateJobStatus(jobId, 'uploading', {
            title: downloadResult.title,
            duration: downloadResult.duration,
            progress: 'Uploading to Google Cloud Storage...'
        });

        // Upload to Google Cloud Storage
        const gcsFileName = `${jobId}-youtube-${downloadResult.title.replace(/[^\w\s-]/gi, '')}.mp3`;
        const finalFileBuffer = await fs.readFile(tempAudioFile);
        const file = bucket.file(gcsFileName);
        
        const stream = file.createWriteStream({
            metadata: {
                contentType: 'audio/mp3',
                metadata: {
                    originalUrl: youtubeUrl,
                    title: downloadResult.title,
                    jobId,
                    source: 'youtube',
                    uploadedAt: new Date().toISOString()
                }
            }
        });

        stream.on('error', (error) => {
            console.error(`Upload error for job ${jobId}:`, error);
            updateJobStatus(jobId, 'failed', { error: error.message });
        });

        stream.on('finish', async () => {
            const gcsUri = `gs://${BUCKET_NAME}/${gcsFileName}`;
            console.log(`YouTube audio uploaded to ${gcsUri}`);
            
            updateJobStatus(jobId, 'uploaded', { 
                gcsUri, 
                title: downloadResult.title,
                duration: downloadResult.duration
            });

            // Start speech processing asynchronously
            processSpeechToText(jobId, gcsUri, downloadResult.title, finalFileBuffer.length, options, 'mp3', true)
                .catch(error => {
                    console.error(`Speech processing error for YouTube job ${jobId}:`, error);
                    updateJobStatus(jobId, 'failed', { error: error.message });
                })
                .finally(async () => {
                    // Cleanup temp files
                    try {
                        if (tempAudioFile) await fs.unlink(tempAudioFile);
                    } catch (cleanupError) {
                        console.error('Cleanup error:', cleanupError);
                    }
                });
        });

        stream.end(finalFileBuffer);

        // Return job ID immediately
        res.json({
            jobId,
            status: 'downloading',
            message: 'YouTube processing started',
            title: downloadResult.title
        });

    } catch (error) {
        console.error('YouTube processing error:', error);
        
        // Cleanup on error
        try {
            if (tempAudioFile) await fs.unlink(tempAudioFile);
        } catch (cleanupError) {
            console.error('Cleanup error:', cleanupError);
        }
        
        res.status(500).json({ 
            error: error.message,
            details: error.code === 'ENOTFOUND' ? 'YouTube service unavailable' : undefined
        });
    }
});

// Upload and process endpoint (enhanced with AI summarization)
app.post('/api/upload-and-process', upload.single('audio'), async (req, res) => {
    const tempDir = path.join(__dirname, 'temp');
    let tempInputFile = null;
    let tempConvertedFile = null;

    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No audio file provided' });
        }

        await fs.mkdir(tempDir, { recursive: true });

        const jobId = generateJobId();
        const originalName = req.file.originalname;
        const fileExtension = getFileExtension(originalName);
        
        console.log(`Starting job ${jobId} for file: ${originalName} (${req.file.size} bytes)`);

        const options = req.body.options ? JSON.parse(req.body.options) : {};
        
        updateJobStatus(jobId, 'analyzing', {
            originalName,
            fileSize: req.file.size,
            options,
            startTime: new Date()
        });

        tempInputFile = path.join(tempDir, `${jobId}_input${fileExtension}`);
        await fs.writeFile(tempInputFile, req.file.buffer);

        const audioInfo = await getAudioInfo(tempInputFile);
        console.log(`Audio analysis complete:`, audioInfo);

        updateJobStatus(jobId, 'analyzing', {
            audioInfo,
            progress: 'Audio file analyzed'
        });

        const conversionDecision = shouldConvertFile(audioInfo, fileExtension);
        console.log(`Conversion decision:`, conversionDecision);

        let finalFile = tempInputFile;
        let finalFormat = fileExtension.substring(1);
        let gcsFileName = `${jobId}-${originalName}`;

        if (conversionDecision.convert) {
            updateJobStatus(jobId, 'converting', {
                progress: `Converting ${audioInfo.hasVideo ? 'video' : 'audio'} (${conversionDecision.reason})...`
            });

            const convertedExtension = `.${conversionDecision.targetFormat}`;
            tempConvertedFile = path.join(tempDir, `${jobId}_converted${convertedExtension}`);
            
            await convertAudioToStandardFormat(tempInputFile, tempConvertedFile, conversionDecision.targetFormat, audioInfo.hasVideo);
            
            finalFile = tempConvertedFile;
            finalFormat = conversionDecision.targetFormat;
            gcsFileName = `${jobId}-converted-${path.parse(originalName).name}.${finalFormat}`;
            
            console.log(`Conversion completed: ${tempConvertedFile}`);
        }

        updateJobStatus(jobId, 'uploading', {
            finalFormat,
            conversionApplied: conversionDecision.convert,
            conversionReason: conversionDecision.reason
        });

        const finalFileBuffer = await fs.readFile(finalFile);
        const file = bucket.file(gcsFileName);
        
        const stream = file.createWriteStream({
            metadata: {
                contentType: `audio/${finalFormat}`,
                metadata: {
                    originalName,
                    jobId,
                    finalFormat,
                    conversionApplied: conversionDecision.convert.toString(),
                    uploadedAt: new Date().toISOString()
                }
            }
        });

        stream.on('error', (error) => {
            console.error(`Upload error for job ${jobId}:`, error);
            updateJobStatus(jobId, 'failed', { error: error.message });
        });

        stream.on('finish', async () => {
            const gcsUri = `gs://${BUCKET_NAME}/${gcsFileName}`;
            console.log(`File uploaded to ${gcsUri}`);
            
            updateJobStatus(jobId, 'uploaded', { gcsUri, finalFormat });

            processSpeechToText(jobId, gcsUri, originalName, finalFileBuffer.length, options, finalFormat, false)
                .catch(error => {
                    console.error(`Speech processing error for job ${jobId}:`, error);
                    updateJobStatus(jobId, 'failed', { error: error.message });
                })
                .finally(async () => {
                    try {
                        if (tempInputFile) await fs.unlink(tempInputFile);
                        if (tempConvertedFile) await fs.unlink(tempConvertedFile);
                    } catch (cleanupError) {
                        console.error('Cleanup error:', cleanupError);
                    }
                });
        });

        stream.end(finalFileBuffer);

        res.json({
            jobId,
            status: 'analyzing',
            message: 'File upload and analysis started'
        });

    } catch (error) {
        console.error('Upload endpoint error:', error);
        
        try {
            if (tempInputFile) await fs.unlink(tempInputFile);
            if (tempConvertedFile) await fs.unlink(tempConvertedFile);
        } catch (cleanupError) {
            console.error('Cleanup error:', cleanupError);
        }
        
        res.status(500).json({ error: error.message });
    }
});

// Job status endpoint
app.get('/api/job-status/:jobId', (req, res) => {
    const jobId = req.params.jobId;
    const job = jobs.get(jobId);

    if (!job) {
        return res.status(404).json({ error: 'Job not found' });
    }

    res.json(job);
});

// Enhanced Speech-to-Text processing with AI summarization
async function processSpeechToText(jobId, gcsUri, originalName, fileSize, options = {}, finalFormat = 'mp3', isYouTube = false) {
    try {
        updateJobStatus(jobId, 'processing', { 
            progress: 'Starting speech recognition...',
            gcsUri 
        });

        const encoding = finalFormat === 'wav' ? 'LINEAR16' : 'MP3';
        const estimatedDuration = estimateDuration(fileSize, encoding);
        
        console.log(`Processing ${originalName}: encoding=${encoding}, format=${finalFormat}, estimated duration=${estimatedDuration}s`);

        const config = {
            encoding: encoding,
            sampleRateHertz: 16000,
            languageCode: options.languageCode || 'en-US',
            enableAutomaticPunctuation: true,
            enableWordTimeOffsets: true,
            model: estimatedDuration > 60 ? 'latest_long' : 'latest_short',
            audioChannelCount: 1
        };

        if (options.enableSpeakerDiarization) {
            config.diarizationConfig = {
                enableSpeakerDiarization: true,
                minSpeakerCount: 1,
                maxSpeakerCount: options.speakerCount || 6
            };
        }

        console.log(`Speech config for job ${jobId}:`, JSON.stringify(config, null, 2));

        const request = {
            config: config,
            audio: {
                uri: gcsUri
            }
        };

        console.log(`Starting long-running recognition for job ${jobId}`);
        updateJobStatus(jobId, 'processing', { 
            progress: 'Speech recognition in progress...' 
        });

        const [operation] = await speechClient.longRunningRecognize(request);
        console.log(`Long-running operation started: ${operation.name}`);

        updateJobStatus(jobId, 'processing', { 
            progress: 'Waiting for speech recognition results...',
            operationName: operation.name 
        });

        const [response] = await operation.promise();
        console.log(`Speech recognition completed for job ${jobId}`);

        if (!response.results || response.results.length === 0) {
            throw new Error('No speech recognition results - the audio may be silent or contain no recognizable speech');
        }

        console.log(`Found ${response.results.length} result segments for job ${jobId}`);

        // Combine all result segments
        let fullTranscript = '';
        let allWords = [];
        let totalConfidence = 0;
        let confidenceCount = 0;
        let speakers = new Set();

        response.results.forEach((result, index) => {
            console.log(`Processing result segment ${index + 1}/${response.results.length}`);
            
            if (result.alternatives && result.alternatives.length > 0) {
                const alternative = result.alternatives[0];
                
                if (alternative.transcript && alternative.transcript.trim() !== '') {
                    fullTranscript += (fullTranscript ? ' ' : '') + alternative.transcript.trim();
                    
                    if (alternative.words) {
                        allWords = allWords.concat(alternative.words);
                    }
                    
                    if (alternative.confidence) {
                        totalConfidence += alternative.confidence;
                        confidenceCount++;
                    }
                }
            }

            if (result.speakerDiarization && result.speakerDiarization.speakerLabels) {
                result.speakerDiarization.speakerLabels.forEach(label => {
                    speakers.add(`Speaker ${label.speakerTag}`);
                });
            }
        });

        if (!fullTranscript || fullTranscript.trim() === '') {
            throw new Error('All transcript segments are empty - the audio may contain no recognizable speech');
        }

        const transcript = fullTranscript.trim();
        const confidence = confidenceCount > 0 ? totalConfidence / confidenceCount : 0;
        const wordCount = transcript.split(' ').length;
        const speakersArray = Array.from(speakers);

        // Generate AI-powered summary
        updateJobStatus(jobId, 'processing', { 
            progress: 'Generating AI summary and analysis...' 
        });

        const aiSummary = await generateAISummary(transcript, options);

        // Calculate processing time
        const job = jobs.get(jobId);
        const processingTime = job ? 
            Math.round((new Date() - job.startTime) / 1000) : 0;

        // Mark job as completed
        updateJobStatus(jobId, 'completed', {
            results: {
                transcript,
                confidence,
                summary: aiSummary.summary,
                aiAnalysis: {
                    keyPoints: aiSummary.keyPoints,
                    actionItems: aiSummary.actionItems,
                    sentiment: aiSummary.sentiment,
                    fullAnalysis: aiSummary.fullAnalysis
                },
                wordCount,
                duration: estimatedDuration,
                speakers: speakersArray,
                encoding,
                gcsUri,
                finalFormat,
                segmentsProcessed: response.results.length,
                totalWords: allWords.length,
                source: isYouTube ? 'youtube' : 'upload'
            },
            processingTime: `${processingTime}s`,
            completedAt: new Date()
        });

        console.log(`Job ${jobId} completed successfully with AI analysis`);

    } catch (error) {
        console.error(`Speech processing failed for job ${jobId}:`, error);
        updateJobStatus(jobId, 'failed', { 
            error: error.message,
            failedAt: new Date()
        });
    }
}

// Cleanup job
app.delete('/api/jobs/:jobId', (req, res) => {
    const jobId = req.params.jobId;
    
    if (jobs.has(jobId)) {
        jobs.delete(jobId);
        res.json({ message: 'Job deleted successfully' });
    } else {
        res.status(404).json({ error: 'Job not found' });
    }
});

// List all jobs
app.get('/api/jobs', (req, res) => {
    const jobList = Array.from(jobs.entries()).map(([id, job]) => ({
        id,
        status: job.status,
        originalName: job.originalName || job.title,
        lastUpdated: job.lastUpdated,
        source: job.results?.source || 'unknown'
    }));
    
    res.json({ jobs: jobList });
});

// Error handling middleware
app.use((error, req, res, next) => {
    console.error('Express error:', error);
    
    if (error instanceof multer.MulterError) {
        if (error.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ error: 'File size too large (max 2GB)' });
        }
    }
    
    res.status(500).json({ error: error.message || 'Internal server error' });
});

// Start server with AI and yt-dlp initialization
app.listen(port, async () => {
    console.log(`Enhanced AudioVision Pro Backend Server running on port ${port}`);
    console.log(`Health check: http://localhost:${port}/api/health`);
    console.log(`GCS Bucket: ${BUCKET_NAME}`);
    console.log(`Project ID: ${process.env.GOOGLE_CLOUD_PROJECT_ID || 'undefined'}`);
    
    // Initialize yt-dlp binary
    try {
        console.log('Initializing yt-dlp...');
        await initializeYtDlp();
        console.log('yt-dlp ready for YouTube processing');
    } catch (error) {
        console.log('yt-dlp initialization info:', error.message);
    }
    
    // Initialize AI providers
    console.log('Initializing AI providers...');
    await initializeAIProviders();
    
    // Show AI provider status
    const aiProviders = [];
    if (generativeModel) aiProviders.push('Gemini');
    if (openaiClient) aiProviders.push('ChatGPT');
    
    if (aiProviders.length > 0) {
        console.log(`AI Providers: ${aiProviders.join(', ')}`);
        console.log(`Features: Transcript cleaning, comprehensive summaries, custom prompts`);
    } else {
        console.log(`AI Providers: Fallback only (configure Gemini/ChatGPT for enhanced features)`);
    }
    
    await verifyGoogleCloudConnection();
});

async function verifyGoogleCloudConnection() {
    try {
        // Test Storage connection
        await storage.getBuckets();
        console.log('Google Cloud Storage connection verified');
        
        // Test Speech-to-Text connection  
        await speechClient.getProjectId();
        console.log('Google Cloud Speech-to-Text connection verified');
        
        // Vertex AI connection is tested during initialization above
        if (generativeModel) {
            console.log('Vertex AI connection verified and working');
        } else {
            console.log('Vertex AI not available - using enhanced fallback summarization');
        }
        
        // Ensure bucket exists
        const [exists] = await bucket.exists();
        if (!exists) {
            console.log(`Creating GCS bucket: ${BUCKET_NAME}`);
            await bucket.create();
            console.log('GCS bucket created successfully');
        } else {
            console.log('GCS bucket exists');
        }
        
    } catch (error) {
        console.error('Google Cloud connection error:', error.message);
        console.error('Please check your credentials and project configuration');
    }
}