"""Looks into the clips that `cargo test film -- --ignored` made (TINYNOTES_CLIPS is their folder):
right way up, right colors, right length. Needs ffmpeg, or `pip install imageio-ffmpeg`."""
import glob, os, re, shutil, subprocess, sys

ffmpeg = shutil.which("ffmpeg")
if not ffmpeg:
    import imageio_ffmpeg
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()

def look(name):
    file = glob.glob(os.path.join(os.environ["TINYNOTES_CLIPS"], f"{name}-*.mp4"))[0]
    out = subprocess.run([ffmpeg, "-i", file, "-f", "null", "-"], capture_output=True, text=True).stderr
    print(file, os.path.getsize(file), "bytes\n", "\n ".join(l.strip() for l in out.splitlines() if "Duration" in l or "Video:" in l or "frame=" in l))
    h, m, s = re.search(r"Duration: (\d+):(\d+):([\d.]+)", out).groups()
    w, t = re.search(r"Video: h264.*?(\d{2,5})x(\d{2,5})", out).groups()
    frame = subprocess.run([ffmpeg, "-loglevel", "error", "-ss", "1", "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    return int(h) * 3600 + int(m) * 60 + float(s), int(w), int(t), frame

secs, w, h, frame = look("encoded")
assert abs(secs - 2) < .1 and (w, h) == (640, 360), (secs, w, h)
at = lambda x, y: tuple(frame[(y * w + x) * 3:][:3])
for (x, y), want in {(60, 60): (255, 0, 0), (600, 60): (0, 255, 0), (60, 300): (0, 0, 255), (600, 300): (255, 255, 255), (30 * 8 + 4, 60): (0, 0, 0)}.items():
    assert all(abs(a - b) < 40 for a, b in zip(at(x, y), want)), ((x, y), at(x, y), want)
if "--screen" in sys.argv:
    secs, w, h, frame = look("screen")
    print("screen", secs, w, h, "average", sum(frame) / len(frame))
    # As long as the recorder said. That depends on how fast the system starts giving pictures.
    said = float(open(glob.glob(os.path.join(os.environ["TINYNOTES_CLIPS"], "screen-*.txt"))[0]).read())
    assert abs(secs - said) < .1 and (w, h) == (500, 300), (secs, said, w, h)
    # The same place as the system's own screenshot shows it. A black clip would mean nothing was recorded.
    if sys.platform == "darwin":
        shot = os.path.join(os.environ["TINYNOTES_CLIPS"], "shot.png")
        subprocess.run(["screencapture", "-x", "-R100,100,500,300", shot], check=True)
        still = subprocess.run([ffmpeg, "-loglevel", "error", "-i", shot, "-vf", "scale=500:300", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
        for name, f in ("clip", frame), ("screenshot", still):
            print(name, "average", sum(f) / len(f))
            for y in range(10, 300, 40):
                print("  ", *("%02x%02x%02x" % tuple(f[(y * 500 + x) * 3:][:3]) for x in range(20, 500, 60)))
        assert sum(still) / len(still) > 40, "scripts/colors.swift isn't on the screen"
        off = sum(abs(a - b) for a, b in zip(frame, still)) / len(still)
        assert off < 12, f"the clip is {off} away from the screenshot"
print("clips: ok")
