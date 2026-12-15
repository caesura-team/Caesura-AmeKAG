"""Original test art and chimes for Echo Platform. No system fonts, codecs or network."""

import io
import struct
import sys
import wave
import zlib
from array import array


# A transparent pixel, midnight blues, station lights, coat and skin colours.
PALETTE = bytes.fromhex("""
    000000 101429 1b2340 25345a 364b73 536d91 7298ab a4c8ca
    ffeed0 ffe595 f3b963 d97752 a53d45 772f4c 442743 28213c
    422e55 745072 a87782 d98c80 f5b495 ffdabb 728bb3 e0fff3
""")


def png(rows, scale):
    """Palette PNG. Stored deflate blocks keep all zlib versions byte-identical."""
    width, height = len(rows[0]) * scale, len(rows) * scale
    raw = bytearray()
    for row in rows:
        assert len(row) * scale == width
        raw.extend((b"\0" + b"".join(bytes([i]) * scale for i in row)) * scale)
    stream = bytearray(b"\x78\x01")
    for start in range(0, len(raw), 65535):
        block = raw[start:start + 65535]
        stream.extend(struct.pack("<BHH", start + len(block) == len(raw), len(block), 65535 - len(block)))
        stream.extend(block)
    stream.extend(struct.pack(">I", zlib.adler32(raw)))

    def chunk(tag, body):
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 3, 0, 0, 0))
            + chunk(b"PLTE", PALETTE) + chunk(b"tRNS", b"\0") + chunk(b"IDAT", stream) + chunk(b"IEND", b""))


def platform(hall):
    rows = [bytearray([2 + min(y // 13, 3)] * 192) for y in range(108)]

    def fill(x, y, w, h, color):
        for row in rows[y:y + h]:
            row[x:x + w] = bytes([color]) * min(w, 192 - x)

    # Across the river, apartment windows and their broken reflections.
    for x in range(0, 192, 12):
        y = 24 + ((x * 7 + 5) % 19)
        fill(x, y, 12, 32, 2)
        for u in range(x + 1, x + 10, 3):
            for v in range(y + 2, 52, 4):
                fill(u, v, 2, 2, (3, 4, 3, 4, 5, 9, 10)[(u * 3 + v) % 7])
    fill(0, 52, 192, 56, 3)
    for i in range(230):
        fill(i * 89 % 192, 52 + i * 43 % 15, 2 + i % 4, 1, 4 + i % 3)
    for i in range(76):
        x, y = (i * 55) % 191, (i * 31) % 54
        fill(x + 1, y, 1, 2, 5)
        fill(x, y + 2, 1, 2, 5)
    fill(0, 64, 192, 2, 1)
    fill(0, 68, 192, 5, 2)
    fill(0, 73, 192, 1, 6)
    fill(0, 79, 192, 29, 2)
    for y in range(80, 108, 7):
        fill(0, y, 192, 1, 3)
    if hall:
        for x in (0, 12, 56, 100, 144, 188):
            fill(x, 0, 5, 80, 1)
            fill(x, 0, 1, 79, 6)
        fill(0, 26, 192, 3, 1)
        fill(0, 57, 192, 18, 15)
        fill(0, 58, 192, 1, 11)
        fill(0, 61, 192, 1, 16)
        for x in range(2, 192, 8):
            fill(x, 63, 1, 11, 16)
        # Brass desk lamp and its pool of light.
        fill(38, 41, 2, 16, 10)
        for i in range(9):
            fill(34 - i, 38 + i, 10 + 2 * i, 1, 12 if i < 7 else 9)
            fill(28 - i, 47 + i, 22 + 2 * i, 1, 10 if i < 5 else 11)
        fill(31, 55, 16, 2, 14)
        fill(19, 57, 42, 1, 9)
    else:
        fill(0, 75, 192, 4, 10)
        for x in range(0, 192, 6):
            fill(x, 76, 3, 1, 9)
        for x in (4, 92, 177):
            fill(x, 0, 6, 86, 1)
            fill(x + 5, 0, 1, 86, 6)
            fill(x, 44, 6, 12, 4)
            fill(x, 45, 6, 2, 10)
            for i in range(18):
                fill(x + 5 + i, 33 - i, 1, 4, 1)
        # A stopped local train.
        fill(0, 36, 74, 34, 3)
        fill(0, 36, 72, 2, 6)
        fill(0, 55, 74, 4, 12)
        for x in range(1, 72, 14):
            fill(x, 41, 11, 11, 2)
            fill(x + 1, 42, 9, 9, 9)
            fill(x + 1, 48, 9, 3, 10)
        fill(68, 59, 5, 4, 8)
    fill(0, 0, 192, 13, 1)
    fill(0, 13, 192, 2, 4)
    for x in (0, 69, 138):
        fill(x, 12, 38, 4, 5)
        fill(x + 2, 13, 34, 2, 23)
    # Suspended sign, window/platform 3.
    for x in (22, 37):
        fill(x, 0, 1, 19, 1)
    fill(18, 19, 24, 15, 1)
    fill(19, 20, 22, 13, 4)
    fill(20, 21, 20, 11, 1)
    for y in (22, 26, 30):
        fill(26, y, 7, 1, 9)
    fill(32, 22, 1, 9, 9)
    return png(rows, 5)


def conductor():
    # Pixel reference deliberately uses hard edges and transparent margins for
    # stage picking. The hat, station badge and ticket stay above the textbox.
    sprite = """
              ......tttttt.....
           ...HHHHHHHHHHHHHHHHH..
         ..HHHHHHHHHHHHHHHHHHHHHH.
        .HHHHHBBBBBBBBBBBBBBBBBBBH.
       .BBBBBBBBB++++BBBBBBBBBBBBBH.
       .BBBBBBBB+****+BBBBBBBBBBBH.
       .BBBBBBBB+****+BBBBBBBBBBH.
       .++++++++B++++B++++++++++B.
      .BBBBBBBBBBBBBBBBBBBBBBBBBBB.
     .BBBBB................HHHHHHB.
     .......hhhHHHHHHhHHHHHHHHHHhh.
        .hhhhHHHhhHHHHhhhHHHHHHHhhh.
       .hhhhHHhhhhhHHHHhhhhHHHHHhhh.
       .hhhHHhhsshhhhhsssshhhhHHHhh.
       .hhhHhsSSSShhhSSSSSshhhhhHhh.
       .hhhhSSSSSSShSSSSSSSShhhhhhh.
       .hhhhSSSSSSSSSSSSSSSShhhhssh.
       .hhhhs...SSSSSS....SShhhsSSs.
       .hhhS.*B.SSSSSS.*B.SShhhSSsh.
       .hhhS.BB.SSSSSS.BB.SShhhsShh.
       .hhhSSttSSSSSSSSttSSShhhshhh.
       .hhhsSSSSSSSSSSSSSSSshhhhhhh.
       .hhhhsSSSS....SSSSSshhhhhhhh.
       .hhhhhsSSSSSSSSSSSsshhhhhhhh.
       .hhhhhhsssSSSSSssssshhhhhhhh.
      .hhhhhhhhhsssssSSSSshhhhhhhhh.
      .hhhhhh.RRRRSSSSSRRRRR.hhhhhh.
      .hhhhh.RRRRRRRRRRRRRRRR.hhhhh.
     .hhh...rRRRRRRRRRRRRRRRrr...hhh.
     .h..HHHBrRRRRRRRRRRRRrrrBHHH..h.
     ..HHHHHBBrrrrrRRRrrrrrBBBHHHHH..
    .HHHHHHHBBBrRRRRrrrBBBBBBHHHHHHHH.
   .HHHBBBBBBBBBRRRRrBBBBBBBBBBBBBHHHH.
   .HHBBBBBBBBBrRRRrBBBBBBBBBBBBBBBBHH.
  .HHBBBBBBBBBBrRRRrBBBBBBBBBBBBBBBBHH.
  .HHBBBBBBBBBrRRRrBBB+BBB******BBBBHH.
  .HHBBBBBBBBBrRRRrBBBBBBBBBBBBBBBBBHH.
  .HHBBBBBBBBBrRRrBBBBBBBBBBBBBBBBBBHH.
  .HHBBBBBBBBBRRrBBBBB+BBBBBBBBBBBBBHH.
  .HHBBBBBBBBBRrBBBBBB+++++++BBBBBBBHH.
  .HHBBBBBBBBBBBBBBBBB+*****+BBBBBBBHH.
  .HHBBBBBBBBBBBBBBBBB+****SSsBBBBBBHH.
  .HHBBBBBB..BBBBBBBBBsSSSSSSs.BBBBBHH.
   .HHBBBBB.BBBBBBBBBBsSSSSSs.BBBBBHH.
   .HHBBBBB.BBBBBBBBBBBsSSss.BBBBBBHH.
   .HHBBBBB.BBBBBBBBBBBB...BBBBBBBBHH.
   .HHBBBBB.BBBBBBBBBBBBBBBBBBBBBBBHH.
   .HHBBBBB.BBBBBBBBBB+BBBBBBBBBBBHH.
   .HHBBBBB.BBBBBBBBBBBBBBBHHHHHHHH.
   .HHBBBBB.BBBBBBBBBBBBBBBB.......
   .HHBBBBB.BBBBBBBBBB+BBBBBB.
   .HHBBBBB.BBBBBBBBBBBBBBBBB.
   .HHBBBBB.BBBBBBBBBBBBBBBBB.
   .HHBBBBB.BBBBBBBBBB+BBBBBB.
   .HHBBBBB.BBBBBBBBBBBBBBBBB.
   .HHBBBBB.BBBBBBBBBBBBBBBBB.
   .HHBBBBB.BBBBBBBBBB+BBBBBB.
   .HHBBBBB.BBBBBBBBBBBBBBBBB.
   .HHBBBBB.BBBBBBBBBBBBBBBBB.
   .HHBBBBB.BBBBBBBBBB+BBBBBB.
"""
    colors = dict(zip(" .tHB+*hsSrR", [0, 1, 6, 5, 3, 10, 8, 15, 19, 21, 12, 11], strict=True))
    return png([[colors[c] for c in line.ljust(42)] for line in sprite.strip("\n").splitlines()], 16)


def melody(notes, beat):
    """Integer triangle waves with a soft attack and decay. The voice cue is a radio signal."""
    rate = 22050
    length = rate * beat // 1000
    pcm = array("h")
    for note in notes:
        for tick in range(length):
            phase = tick * note % rate
            level = 4 * abs(phase - rate // 2) - rate
            gain = min(100, tick) * (length - tick)
            pcm.append(level * gain // (length * 160) if note else 0)
    if sys.byteorder != "little":
        pcm.byteswap()
    stream = io.BytesIO()
    with wave.open(stream, "wb") as out:
        out.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        out.writeframes(pcm.tobytes())
    return stream.getvalue()


def assets():
    return {
        "bg/hall.png": platform(True),
        "bg/platform.png": platform(False),
        "fg/conductor.png": conductor(),
        "bgm/timetable.wav": melody([147, 220, 330, 370, 440, 370, 330, 220,
                                     165, 247, 330, 392, 494, 392, 330, 247,
                                     131, 196, 294, 330, 392, 330, 294, 196,
                                     147, 220, 330, 440, 370, 330, 220, 0], 410),
        "se/bell.wav": melody([988, 784, 1175], 180),
        "voice/signal.wav": melody([660, 0, 660, 0, 880, 880, 880], 155),
    }
