# AudioVision Pro

AI-powered audio and video transcription platform with intelligent summarization and analysis capabilities.

## Overview

AudioVision Pro is a full-stack application that combines Google Cloud Speech-to-Text with advanced AI models (Gemini 2.5 and ChatGPT) to transcribe, analyze, and summarize audio and video content. The platform supports multiple input methods including file uploads, YouTube URLs, and direct audio recording.

## Key Features

- **Multi-source Input**: Upload files, process YouTube videos, or record audio directly
- **Advanced Transcription**: Google Cloud Speech-to-Text with speaker diarization
- **AI-Powered Analysis**: Automatic cleaning, summarization, and insight extraction using Gemini 2.5 or ChatGPT
- **Custom Analysis**: Run custom prompts against transcripts for specific information extraction
- **YouTube Integration**: yt-dlp-based reliable YouTube video processing
- **Real-time Status**: Job tracking with polling and progress updates
- **Enhanced UI**: Modern React-based interface with tabbed navigation

## Technology Stack

### Backend
- Node.js with Express
- Google Cloud Platform:
  - Speech-to-Text API
  - Cloud Storage
  - Vertex AI (Gemini 2.5)
- OpenAI API (ChatGPT)
- yt-dlp-wrap for YouTube downloads
- FFmpeg for audio/video processing

### Frontend
- React (via CDN)
- Vanilla JavaScript
- Modern CSS with gradients and animations

## File Structure

```
audiovision-pro/
│
├── server.js                      # Main backend server
├── enhanced-audio-app.html        # Frontend single-page application
├── package.json                   # Node.js dependencies
├── .env                          # Environment variables (create this)
├── README.md                     # This file
│
├── temp/                         # Temporary file storage (auto-created)
│   ├── {jobId}_input.*          # Original uploaded files
│   ├── {jobId}_converted.*      # Converted audio files
│   └── {jobId}_youtube.mp3      # Downloaded YouTube audio
│
├── keys/                         # API keys directory (optional)
│   └── openai-key.txt           # OpenAI API key file
│
└── service-account-key.json     # Google Cloud credentials
```

## Program Flow

### High-Level Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         USER INTERFACE                           │
│                   (enhanced-audio-app.html)                      │
│                                                                   │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐       │
│  │Dashboard │  │Audio     │  │In Process│  │ Library  │       │
│  │          │  │Input     │  │          │  │          │       │
│  └────┬─────┘  └────┬─────┘  └────┬─────┘  └────┬─────┘       │
└───────┼─────────────┼─────────────┼─────────────┼──────────────┘
        │             │             │             │
        │             │             │             │
        └─────────────┴─────────────┴─────────────┘
                      │
                      │ HTTP Requests
                      ▼
┌─────────────────────────────────────────────────────────────────┐
│                      BACKEND SERVER                              │
│                        (server.js)                               │
│                                                                   │
│  ┌────────────────────────────────────────────────────────┐    │
│  │                    API Endpoints                        │    │
│  │                                                          │    │
│  │  /api/health                Check system status         │    │
│  │  /api/upload-and-process    Upload audio/video files   │    │
│  │  /api/process-youtube       Process YouTube URLs        │    │
│  │  /api/job-status/:jobId     Poll job progress          │    │
│  │  /api/jobs                  List all jobs               │    │
│  └────────────────────────────────────────────────────────┘    │
│                                                                   │
└───────┬───────────────────┬───────────────────┬──────────────────┘
        │                   │                   │
        │                   │                   │
        ▼                   ▼                   ▼
┌─────────────┐    ┌─────────────┐    ┌─────────────┐
│   YouTube   │    │   FFmpeg    │    │  Job Queue  │
│  Download   │    │ Audio Conv. │    │  (In-Mem)   │
│  (yt-dlp)   │    │             │    │             │
└─────────────┘    └─────────────┘    └─────────────┘
        │                   │                   │
        └───────────────────┴───────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────────┐
│                    GOOGLE CLOUD PLATFORM                         │
│                                                                   │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────┐     │
│  │   Storage    │    │  Speech-to-  │    │  Vertex AI   │     │
│  │   (GCS)      │◄───┤    Text      │◄───┤  (Gemini)    │     │
│  │              │    │              │    │              │     │
│  └──────────────┘    └──────────────┘    └──────────────┘     │
│                                                                   │
└─────────────────────────────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────────┐
│                         AI PROVIDERS                             │
│                                                                   │
│  ┌──────────────────────┐        ┌──────────────────────┐      │
│  │   Google Gemini 2.5  │        │   OpenAI ChatGPT     │      │
│  │   - Transcript Clean │        │   - Transcript Clean │      │
│  │   - Summarization    │        │   - Summarization    │      │
│  │   - Custom Analysis  │        │   - Custom Analysis  │      │
│  └──────────────────────┘        └──────────────────────┘      │
│                                                                   │
└─────────────────────────────────────────────────────────────────┘
```

### Processing Flow

```
┌──────────────┐
│ User uploads │
│ audio/video  │
│ or YouTube   │
└──────┬───────┘
       │
       ▼
┌──────────────────────────┐
│ 1. File/URL Validation   │
│    - Check format        │
│    - Generate job ID     │
└──────┬───────────────────┘
       │
       ▼
┌──────────────────────────┐     ┌─────────────────┐
│ 2. Download/Convert      │────►│ YouTube: yt-dlp │
│    - yt-dlp (YouTube)    │     │ Files: FFmpeg   │
│    - FFmpeg (files)      │     └─────────────────┘
│    - Convert to MP3      │
│    - 16kHz, mono         │
└──────┬───────────────────┘
       │
       ▼
┌──────────────────────────┐
│ 3. Upload to GCS         │
│    - Store audio file    │
│    - Generate GCS URI    │
└──────┬───────────────────┘
       │
       ▼
┌──────────────────────────┐
│ 4. Speech-to-Text        │
│    - Long-running API    │
│    - Speaker diarization │
│    - Word timestamps     │
└──────┬───────────────────┘
       │
       ▼
┌──────────────────────────┐
│ 5. AI Analysis           │
│    ┌──────────────────┐  │
│    │ Transcript Clean │  │
│    └────────┬─────────┘  │
│             ▼             │
│    ┌──────────────────┐  │
│    │ Generate Summary │  │
│    │ - Executive      │  │
│    │ - Detailed       │  │
│    │ - Key Insights   │  │
│    │ - Action Items   │  │
│    └────────┬─────────┘  │
│             ▼             │
│    ┌──────────────────┐  │
│    │ Optional: Custom │  │
│    │ User Prompts     │  │
│    └──────────────────┘  │
└──────┬───────────────────┘
       │
       ▼
┌──────────────────────────┐
│ 6. Return Results        │
│    - Transcript          │
│    - Summary             │
│    - AI Analysis         │
│    - Metadata            │
└──────────────────────────┘
```

## Prerequisites

### Required Software
- Node.js (v16 or higher)
- npm (Node Package Manager)
- FFmpeg (installed globally)

### Required Accounts & Services
1. **Google Cloud Platform Account**
   - Enable APIs:
     - Speech-to-Text API
     - Cloud Storage API
     - Vertex AI API
   - Create a service account with appropriate permissions
   - Download service account JSON key

2. **OpenAI Account** (Optional)
   - Get API key from https://platform.openai.com/api-keys

### Optional
- Google Cloud Storage bucket (will be auto-created if it doesn't exist)

## Installation

### 1. Clone or Download the Repository

```bash
# Create project directory
mkdir audiovision-pro
cd audiovision-pro

# Copy server.js and enhanced-audio-app.html to this directory
```

### 2. Install Dependencies

```bash
npm install
```

This will install:
- express
- multer
- cors
- @google-cloud/storage
- @google-cloud/speech
- @google-cloud/vertexai
- ffmpeg-static
- fluent-ffmpeg
- yt-dlp-wrap
- openai
- uuid
- dotenv

### 3. Install FFmpeg

**macOS (using Homebrew):**
```bash
brew install ffmpeg
```

**Ubuntu/Debian:**
```bash
sudo apt-get update
sudo apt-get install ffmpeg
```

**Windows:**
Download from https://ffmpeg.org/download.html and add to PATH

### 4. Set Up Google Cloud Credentials

1. Create a service account in Google Cloud Console
2. Grant permissions:
   - Storage Admin
   - Cloud Speech Administrator
   - Vertex AI User
3. Download JSON key file
4. Save as `service-account-key.json` in project root

### 5. Configure Environment Variables

Create a `.env` file in the project root:

```env
# Google Cloud Configuration
GOOGLE_CLOUD_PROJECT_ID=your-project-id
GOOGLE_APPLICATION_CREDENTIALS=./service-account-key.json
GCS_BUCKET_NAME=your-bucket-name

# Server Configuration
PORT=3001

# OpenAI Configuration (Optional)
OPENAI_API_KEY=sk-your-openai-key-here
# OR
OPENAI_API_KEY_FILE=./keys/openai-key.txt
```

### 6. (Optional) Set Up OpenAI

If using ChatGPT features:

```bash
# Create keys directory
mkdir keys

# Add your OpenAI API key
echo "sk-your-openai-key-here" > keys/openai-key.txt
```

## Usage

### Starting the Server

```bash
# Production mode
node server.js

# Development mode (with auto-restart)
npm run dev
```

Expected output:
```
Enhanced AudioVision Pro Backend Server running on port 3001
Health check: http://localhost:3001/api/health
GCS Bucket: your-bucket-name
Project ID: your-project-id
Initializing yt-dlp...
yt-dlp ready for YouTube processing
Initializing AI providers...
Vertex AI initialized: us-central1 / gemini-2.5-pro
OpenAI (ChatGPT) initialized successfully
AI Providers: Gemini, ChatGPT
✅ Google Cloud Storage connection verified
✅ Google Cloud Speech-to-Text connection verified
✅ Vertex AI connection verified and working
✅ GCS bucket exists
```

### Opening the Frontend

1. Open `enhanced-audio-app.html` in a web browser
2. Configure backend URL (default: http://localhost:3001/api)
3. Click "Test Connection" to verify backend connectivity

### Processing Files

#### Method 1: File Upload
1. Navigate to "Audio Input" tab
2. Drag and drop files or click to browse
3. Supported formats: MP3, WAV, M4A, MP4, MOV, AVI, MKV, FLAC, OGG, AAC
4. Files are automatically processed

#### Method 2: YouTube URL
1. Navigate to "Audio Input" tab
2. Enter YouTube URL in the input field
3. Click "Process Video"
4. Download and transcription start automatically

#### Method 3: Audio Recording
1. Navigate to "Audio Input" tab
2. Click the microphone button
3. Allow microphone access
4. Click stop when finished
5. Recording is automatically processed

### Monitoring Progress

- **In Process Tab**: View all files and their processing status
- **Processing Logs**: Bottom panel shows real-time processing updates
- **Dashboard**: Current job status and system health

### Viewing Results

1. Navigate to "Library" tab
2. View completed transcriptions
3. Expand "AI Analysis Summary" for insights
4. Use "Custom Analysis" to ask specific questions about the content

## API Reference

### Health Check
```http
GET /api/health
```

Response:
```json
{
  "status": "healthy",
  "timestamp": "2025-10-02T05:00:00.000Z",
  "services": {
    "storage": "connected",
    "speech": "connected",
    "gemini": "available",
    "openai": "available",
    "youtube": "available (yt-dlp)"
  },
  "aiProviders": {
    "gemini": true,
    "openai": true
  }
}
```

### Upload and Process File
```http
POST /api/upload-and-process
Content-Type: multipart/form-data

audio: [file]
options: {
  "languageCode": "en-US",
  "enableSpeakerDiarization": true,
  "speakerCount": 2,
  "aiProvider": "gemini"
}
```

Response:
```json
{
  "jobId": "uuid-here",
  "status": "analyzing",
  "message": "File upload and analysis started"
}
```

### Process YouTube URL
```http
POST /api/process-youtube
Content-Type: application/json

{
  "youtubeUrl": "https://www.youtube.com/watch?v=...",
  "options": {
    "languageCode": "en-US",
    "enableSpeakerDiarization": true,
    "speakerCount": 2
  }
}
```

Response:
```json
{
  "jobId": "uuid-here",
  "status": "downloading",
  "message": "YouTube processing started",
  "title": "Video Title"
}
```

### Check Job Status
```http
GET /api/job-status/:jobId
```

Response:
```json
{
  "status": "completed",
  "results": {
    "transcript": "Full transcript...",
    "summary": "AI-generated summary...",
    "confidence": 0.95,
    "wordCount": 1250,
    "duration": 300,
    "aiAnalysis": {
      "keyPoints": ["..."],
      "actionItems": ["..."],
      "fullAnalysis": "..."
    }
  }
}
```

## Configuration Options

### Speech-to-Text Settings

```javascript
{
  languageCode: 'en-US',           // Language of audio
  enableSpeakerDiarization: true,  // Identify different speakers
  speakerCount: 2,                 // Expected number of speakers (1-6)
  enableAutomaticPunctuation: true, // Add punctuation automatically
  model: 'latest_long'             // Use long-form model for better accuracy
}
```

### AI Provider Selection

Choose between Gemini and ChatGPT in the Dashboard:
- **Gemini 2.5 Pro**: Default, optimized for summarization
- **ChatGPT (GPT-4o)**: Alternative, requires OpenAI API key

## Troubleshooting

### Common Issues

#### 1. "Cannot connect to backend"
- Ensure server is running: `node server.js`
- Check backend URL in Dashboard
- Verify port 3001 is not blocked

#### 2. "YouTube download failed (403)"
- yt-dlp binary may need updating
- Video may be age-restricted or private
- Try a different video to test

#### 3. "Google Cloud connection error"
- Verify service account JSON path
- Check API enablement in GCP Console
- Ensure service account has correct permissions

#### 4. "No speech recognition results"
- Audio may be silent or corrupted
- Check audio file plays correctly
- Verify file format is supported

#### 5. "AI Provider not available"
- Check Vertex AI is enabled in GCP
- Verify OpenAI API key is correct
- Check console logs for initialization errors

### Debug Mode

Enable detailed logging by checking the "Processing Logs" panel at the bottom of the interface.

## Performance Considerations

### File Size Limits
- Free tier: 100MB per file
- Premium tier: 2GB per file
- Storage limit: 5GB (free) / 100GB (premium)

### Processing Time
- Transcription: ~1 minute per 10 minutes of audio
- AI analysis: ~30-60 seconds additional
- YouTube download: Varies by video length and quality

### Optimization Tips
1. Convert videos to audio before upload to save time
2. Use mono audio at 16kHz for fastest processing
3. Batch process multiple files during off-peak hours
4. Enable speaker diarization only when needed

## Security Notes

- Never commit `.env` file or API keys to version control
- Keep service account JSON secure and restricted
- Use environment variables for sensitive data
- Implement authentication for production deployments
- Set up CORS restrictions in production

## Future Enhancements

- [ ] User authentication and multi-tenancy
- [ ] Database persistence (PostgreSQL)
- [ ] Redis for job queue management
- [ ] Webhook notifications
- [ ] Export transcripts to various formats (PDF, DOCX, SRT)
- [ ] Real-time streaming transcription
- [ ] Batch processing API
- [ ] Advanced search and filtering
- [ ] Transcript editing interface

## License

MIT License - See LICENSE file for details

## Support

For issues and questions:
1. Check the Troubleshooting section
2. Review console logs for error messages
3. Verify all prerequisites are installed
4. Check Google Cloud Platform status

## Credits

Built with:
- Google Cloud Speech-to-Text
- Google Vertex AI (Gemini 2.5)
- OpenAI GPT-4o
- yt-dlp
- FFmpeg
- React
- Express.js

---

**AudioVision Pro** - AI-Powered Audio & Video Transcription Platform
