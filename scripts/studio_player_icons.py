"""Bounded, data-only conversion of an author's square PNG to native icons."""

import struct
import zlib


PNG = b"\x89PNG\r\n\x1a\n"


def _check(ok):
    if not ok:
        raise ValueError("Use a square, noninterlaced 8-bit RGB/RGBA PNG, 16–1024 pixels, up to 8 MiB.")


def _chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def _decode(png):
    _check(isinstance(png, bytes) and png.startswith(PNG) and len(png) <= 8 * 1024 * 1024)
    offset, width, channels = 8, 0, 0
    data = bytearray()
    finished = False
    while True:
        _check(offset + 12 <= len(png))
        length, kind = struct.unpack_from(">I4s", png, offset)
        end = offset + 12 + length
        _check(end <= len(png) and kind.isalpha() and not (kind[2] & 32))
        body = png[offset + 8:end - 4]
        _check(zlib.crc32(kind + body) == int.from_bytes(png[end - 4:end], "big"))
        _check(width or kind == b"IHDR")
        if kind == b"IHDR":
            _check(width == 0 and length == 13)
            width, height, depth, mode, compression, filtering, interlace = struct.unpack(">IIBBBBB", body)
            _check(16 <= width <= 1024 and width == height and depth == 8 and
                   mode in (2, 6) and compression == filtering == interlace == 0)
            channels = 4 if mode == 6 else 3
        elif kind == b"IDAT":
            _check(not finished)
            data.extend(body)
        elif kind == b"IEND":
            _check(length == 0 and end == len(png) and data)
            break
        elif kind == b"PLTE":
            _check(not data and 0 < length <= 768 and length % 3 == 0)
        else:
            _check(kind[0] & 32 and kind not in (b"acTL", b"fcTL", b"fdAT", b"tRNS"))
            finished |= bool(data)
        offset = end
    stride = width * channels
    expected = (stride + 1) * width
    inflate = zlib.decompressobj()
    try:
        scan = inflate.decompress(data, expected + 1)
    except zlib.error as error:
        raise ValueError("Corrupt PNG image stream.") from error
    _check(len(scan) == expected and inflate.eof and not inflate.unused_data and not inflate.unconsumed_tail)
    rgba, previous = bytearray(), bytearray(stride)
    for row in range(0, expected, stride + 1):
        mode = scan[row]
        _check(mode <= 4)
        line = bytearray(scan[row + 1:row + stride + 1])
        if mode:
            for i in range(stride):
                a = line[i - channels] if i >= channels else 0
                b = previous[i]
                c = previous[i - channels] if i >= channels else 0
                if mode == 4:
                    pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                    predictor = a if pa <= pb and pa <= pc else b if pb <= pc else c
                else:
                    predictor = a if mode == 1 else b if mode == 2 else (a + b) // 2
                line[i] = (line[i] + predictor) & 255
        if channels == 4:
            rgba.extend(line)
        else:
            for x in range(0, stride, 3):
                rgba.extend(line[x:x + 3])
                rgba.append(255)
        previous = line
    return width, bytes(rgba)


def _scaled(raw, size, target):
    # Area sampling in premultiplied-alpha space keeps transparent edges
    # clean at small sizes. Never use an external decoder for project bytes.
    result = bytearray()
    for y in range(target):
        first_y = y * size // target
        end_y = max(first_y + 1, (y + 1) * size // target)
        for x in range(target):
            first_x = x * size // target
            end_x = max(first_x + 1, (x + 1) * size // target)
            red = green = blue = alpha = 0
            for row in range(first_y, end_y):
                for col in range(first_x, end_x):
                    p = (row * size + col) * 4
                    a = raw[p + 3]
                    red += raw[p] * a
                    green += raw[p + 1] * a
                    blue += raw[p + 2] * a
                    alpha += a
            count = (end_y - first_y) * (end_x - first_x)
            norm = alpha or 1
            result.extend((red // norm, green // norm, blue // norm, (alpha + count // 2) // count))
    return bytes(result)


class PlayerIcon:
    def __init__(self, png):
        self.original, pixels = _decode(png)
        self.sizes = {self.original: pixels}

    def _pixels(self, size):
        _check(size in (16, 32, 48, 64, 128, 256, 512, 1024))
        if size not in self.sizes:
            source = min((n for n in self.sizes if n >= size and n % size == 0), default=self.original)
            self.sizes[size] = _scaled(self.sizes[source], source, size)
        return self.sizes[size]

    def png(self, size):
        raw = self._pixels(size)
        pixels = b"".join(b"\0" + raw[i:i + size * 4] for i in range(0, len(raw), size * 4))
        return (PNG + _chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)) +
                _chunk(b"IDAT", zlib.compress(pixels)) + _chunk(b"IEND", b""))

    def icns(self):
        data = bytearray()
        for kind, size in ((b"ic09", 512), (b"ic08", 256), (b"ic07", 128), (b"icp6", 64),
                           (b"icp5", 32), (b"icp4", 16), (b"ic11", 32), (b"ic12", 64),
                           (b"ic13", 256), (b"ic14", 512), (b"ic10", 1024)):
            if size > max(self.original, 512):
                continue
            png = self.png(size)
            data.extend(kind + struct.pack(">I", len(png) + 8) + png)
        return b"icns" + struct.pack(">I", len(data) + 8) + data

    def ico(self):
        sizes = (256, 64, 48, 32, 16)
        header = bytearray(struct.pack("<HHH", 0, 1, len(sizes)))
        blocks = bytearray()
        for size in sizes:
            raw = self._pixels(size)
            # NSIS also consumes this icon. Emit BGRA DIBs and the 1-bit
            # mask, avoiding a dependency on a PNG-aware icon loader.
            pixels = bytearray()
            stride = ((size + 31) // 32) * 4
            mask = bytearray(stride * size)
            for row in range(size):
                for col in range(size):
                    p = ((size - row - 1) * size + col) * 4
                    pixels.extend((raw[p + 2], raw[p + 1], raw[p], raw[p + 3]))
                    if not raw[p + 3]:
                        mask[row * stride + col // 8] |= 128 >> (col % 8)
            block = struct.pack("<IIIHHIIIIII", 40, size, size * 2, 1, 32, 0, len(pixels), 0, 0, 0, 0)
            block += pixels + mask
            header.extend(struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32,
                                      len(block), 6 + 16 * len(sizes) + len(blocks)))
            blocks.extend(block)
        return bytes(header + blocks)
