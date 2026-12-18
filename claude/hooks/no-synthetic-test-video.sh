#!/bin/bash
# Refuses an ffmpeg call that makes a synthetic test video or photo from a lavfi pattern source
# (testsrc, smptebars, color=..., mandelbrot, ...). Liam 2026-12-18: tests use real creator videos.
# Audio-only sources (sine, anullsrc) stay allowed. SYNTHETIC_VIDEO_OK=1 in the command allows it
# for a test that needs a pattern on purpose (a codec or frame-accuracy check).
input=$(cat)
case "$input" in *lavfi*) ;; *) exit 0 ;; esac
cmd=$(jq -r '.tool_input.command // ""' <<<"$input")
case "$cmd" in *SYNTHETIC_VIDEO_OK=1*) exit 0 ;; esac
if printf '%s' "$cmd" | grep -Eq '(^|[^a-z_])(testsrc2?|rgbtestsrc|yuvtestsrc|smptebars|smptehdbars|pal75bars|pal100bars|allrgb|allyuv|color|colorspectrum|colorchart|mandelbrot|life|cellauto|gradients|zoneplate|haldclutsrc|nullsrc)[=:[:space:]"'\'']'; then
  echo "Blocked: this makes a synthetic colour-pattern video. Tests use real creator videos: run ~/.claude/bin/real-test-video (options: --count N, --seconds S, --photo, --square, --platform tiktok|instagram, --json). Only a test that needs a pattern on purpose may add SYNTHETIC_VIDEO_OK=1 to the command." >&2
  exit 2
fi
exit 0
