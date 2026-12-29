"""Listens to the recording that `cargo test recorder` made (TINYNOTES_SOUND is the file): five
seconds of a 440 Hz tone, all the way through. Needs ffmpeg, or `pip install imageio-ffmpeg`."""
import array, math, os, shutil, subprocess

ffmpeg = shutil.which("ffmpeg")
if not ffmpeg:
    import imageio_ffmpeg
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()

file, rate = os.environ["TINYNOTES_SOUND"], 16000
about = subprocess.run([ffmpeg, "-i", file], capture_output=True, text=True).stderr
print(os.path.getsize(file), "bytes\n", "\n ".join(l.strip() for l in about.splitlines() if "Duration" in l or "Audio:" in l))
assert "Audio: aac (LC)" in about and "mono" in about
raw = subprocess.run([ffmpeg, "-loglevel", "error", "-i", file, "-f", "s16le", "-ac", "1", "-ar", str(rate), "-"], capture_output=True, check=True).stdout
x = array.array("h", raw)
assert abs(len(x) / rate - 5) < .2, len(x) / rate
for at in range(rate // 4, len(x) - rate // 2, rate // 4):
    part = x[at:at + rate // 4]
    power = sum(v * v for v in part) / len(part)
    tone = [sum(v * f(math.tau * 440 * i / rate) for i, v in enumerate(part)) / len(part) for f in (math.sin, math.cos)]
    share = 2 * (tone[0] ** 2 + tone[1] ** 2) / max(power, 1)
    # Between the two microphones the tone starts over, which costs a little there.
    assert share > (.5 if abs(at / rate - 3) < .3 else .97) and abs(math.sqrt(power) - 6364) < 700, (at / rate, share, math.sqrt(power))
print("sound: ok")
