package com.baqalatypro.pos;

import android.content.Context;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import java.io.File;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Pure Android MediaExtractor + MediaCodec decoder that converts M4A/AAC, OGG/Opus,
 * WAV, MP3, etc. into Whisper-ready 16 kHz Mono PCM float32 samples in memory
 * WITHOUT modifying the original audio file or writing extra temp audio files.
 *
 * Supports both MediaStore content:// URIs and legacy absolute File paths.
 */
final class AudioPcmDecoder {
    static final int TARGET_SAMPLE_RATE = 16000;
    private static final int TIMEOUT_US = 10_000;
    // Cap decoded buffer at ~30 minutes of 16 kHz mono float32 to prevent OOM on damaged headers.
    private static final int MAX_SAMPLES = TARGET_SAMPLE_RATE * 60 * 30;

    private AudioPcmDecoder() {}

    static float[] decodeToMono16k(
        Context context,
        Uri contentUri,
        File legacyFile,
        AtomicBoolean cancelFlag
    ) throws Exception {
        MediaExtractor extractor = new MediaExtractor();
        MediaCodec codec = null;
        try {
            if (contentUri != null) {
                extractor.setDataSource(context, contentUri, null);
            } else if (legacyFile != null && legacyFile.exists()) {
                extractor.setDataSource(legacyFile.getAbsolutePath());
            } else {
                throw new Exception("ملف الصوت غير موجود أو تعذر الوصول إليه.");
            }

            int audioTrackIndex = -1;
            MediaFormat inputFormat = null;
            String mime = null;
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat fmt = extractor.getTrackFormat(i);
                String m = fmt.getString(MediaFormat.KEY_MIME);
                if (m != null && m.startsWith("audio/")) {
                    audioTrackIndex = i;
                    inputFormat = fmt;
                    mime = m;
                    break;
                }
            }

            if (audioTrackIndex < 0 || inputFormat == null || mime == null) {
                throw new Exception("الملف لا يحتوي على مسار صوتي صالح.");
            }

            extractor.selectTrack(audioTrackIndex);
            codec = MediaCodec.createDecoderByType(mime);
            codec.configure(inputFormat, null, null, 0);
            codec.start();

            int srcSampleRate = inputFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)
                ? inputFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                : TARGET_SAMPLE_RATE;
            int srcChannels = inputFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)
                ? inputFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                : 1;
            int pcmEncoding = inputFormat.containsKey(MediaFormat.KEY_PCM_ENCODING)
                ? inputFormat.getInteger(MediaFormat.KEY_PCM_ENCODING)
                : android.media.AudioFormat.ENCODING_PCM_16BIT;

            List<float[]> chunks = new ArrayList<>();
            int totalMonoFrames = 0;
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            boolean inputDone = false;
            boolean outputDone = false;

            while (!outputDone) {
                if (cancelFlag != null && cancelFlag.get()) {
                    throw new Exception("cancelled");
                }

                if (!inputDone) {
                    int inIndex = codec.dequeueInputBuffer(TIMEOUT_US);
                    if (inIndex >= 0) {
                        ByteBuffer inBuf = codec.getInputBuffer(inIndex);
                        if (inBuf != null) {
                            inBuf.clear();
                            int sampleSize = extractor.readSampleData(inBuf, 0);
                            if (sampleSize < 0) {
                                codec.queueInputBuffer(
                                    inIndex, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM
                                );
                                inputDone = true;
                            } else {
                                long pts = extractor.getSampleTime();
                                codec.queueInputBuffer(inIndex, 0, sampleSize, pts, 0);
                                extractor.advance();
                            }
                        }
                    }
                }

                int outIndex = codec.dequeueOutputBuffer(info, TIMEOUT_US);
                if (outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat outFmt = codec.getOutputFormat();
                    if (outFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                        srcSampleRate = outFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                    }
                    if (outFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                        srcChannels = outFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                    }
                    if (outFmt.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                        pcmEncoding = outFmt.getInteger(MediaFormat.KEY_PCM_ENCODING);
                    }
                } else if (outIndex >= 0) {
                    if (info.size > 0) {
                        ByteBuffer outBuf = codec.getOutputBuffer(outIndex);
                        if (outBuf != null) {
                            outBuf.position(info.offset);
                            outBuf.limit(info.offset + info.size);
                            outBuf.order(ByteOrder.LITTLE_ENDIAN);
                            float[] mono = extractMonoFloat(outBuf, Math.max(1, srcChannels), pcmEncoding);
                            if (mono.length > 0) {
                                chunks.add(mono);
                                totalMonoFrames += mono.length;
                                if (totalMonoFrames > MAX_SAMPLES * 4) {
                                    codec.releaseOutputBuffer(outIndex, false);
                                    throw new Exception("حجم الصوت المفكوك يتجاوز الحد الآمن للذاكرة.");
                                }
                            }
                        }
                    }
                    codec.releaseOutputBuffer(outIndex, false);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                        outputDone = true;
                    }
                }
            }

            if (totalMonoFrames <= 0) {
                throw new Exception("ملف الصوت فارغ أو لا يحتوي على عينات قابلة للفك.");
            }

            float[] fullMono = new float[totalMonoFrames];
            int offset = 0;
            for (float[] c : chunks) {
                System.arraycopy(c, 0, fullMono, offset, c.length);
                offset += c.length;
            }

            if (srcSampleRate == TARGET_SAMPLE_RATE) {
                return fullMono;
            }
            return resampleLinear(fullMono, srcSampleRate, TARGET_SAMPLE_RATE);
        } finally {
            if (codec != null) {
                try {
                    codec.stop();
                } catch (Exception ignored) {}
                try {
                    codec.release();
                } catch (Exception ignored) {}
            }
            try {
                extractor.release();
            } catch (Exception ignored) {}
        }
    }

    private static float[] extractMonoFloat(ByteBuffer buf, int channels, int pcmEncoding) {
        if (pcmEncoding == android.media.AudioFormat.ENCODING_PCM_FLOAT) {
            int totalSamples = buf.remaining() / 4;
            int frames = totalSamples / channels;
            float[] out = new float[frames];
            for (int f = 0; f < frames; f++) {
                float sum = 0f;
                for (int c = 0; c < channels; c++) {
                    sum += buf.getFloat();
                }
                out[f] = clampSample(sum / channels);
            }
            return out;
        }
        // Standard signed 16-bit PCM
        int totalSamples = buf.remaining() / 2;
        int frames = totalSamples / channels;
        float[] out = new float[frames];
        for (int f = 0; f < frames; f++) {
            float sum = 0f;
            for (int c = 0; c < channels; c++) {
                short s = buf.getShort();
                sum += s / 32768.0f;
            }
            out[f] = clampSample(sum / channels);
        }
        return out;
    }

    private static float[] resampleLinear(float[] input, int srcRate, int dstRate) {
        if (srcRate <= 0 || dstRate <= 0 || input.length == 0) {
            return input;
        }
        double ratio = (double) srcRate / (double) dstRate;
        int outLen = Math.max(1, (int) Math.floor(input.length / ratio));
        if (outLen > MAX_SAMPLES) {
            outLen = MAX_SAMPLES;
        }
        float[] out = new float[outLen];
        for (int i = 0; i < outLen; i++) {
            double srcPos = i * ratio;
            int idx = (int) srcPos;
            double frac = srcPos - idx;
            if (idx + 1 < input.length) {
                out[i] = (float) (input[idx] * (1.0 - frac) + input[idx + 1] * frac);
            } else if (idx < input.length) {
                out[i] = input[idx];
            }
        }
        return out;
    }

    private static float clampSample(float v) {
        if (v > 1.0f) return 1.0f;
        if (v < -1.0f) return -1.0f;
        return v;
    }
}
