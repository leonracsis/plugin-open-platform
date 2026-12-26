# Ogg Opus regression fixtures

These are synthetic sine tones encoded by FFmpeg 9.1. They contain no recorded speech or user data. The test suite reads the checked-in `.ogg` files and does not need FFmpeg installed.

From this fixtures directory, the files were generated with:

```sh
ffmpeg -f lavfi -i 'sine=frequency=440:sample_rate=16000:duration=1' -ac 1 -ar 16000 -c:a libopus -b:a 24k -frame_duration 20 -application voip ffmpeg-20ms-mono.ogg
ffmpeg -f lavfi -i 'sine=frequency=330:sample_rate=16000:duration=1' -ac 1 -ar 16000 -c:a libopus -b:a 24k -frame_duration 60 -application voip ffmpeg-60ms-mono.ogg
ffmpeg -f lavfi -i 'sine=frequency=440:sample_rate=16000:duration=10' -ac 1 -ar 16000 -c:a libopus -b:a 12k -frame_duration 20 -application voip ffmpeg-10s-mono.ogg
```

The 20 ms fixture has 50 Opus packets on its first audio page and one trimmed packet on its end page. The Opus packets are each 20 ms; the last packet contributes only 6.5 ms of playable audio after end trimming. The header pre-skip is 312 samples, so its playable duration is exactly one second. The 10-second fixture exercises the inclusive duration limit.
