#!/usr/bin/env python3
"""Generate Studio stress projects C and Deep, or check a copy against their frozen sources."""
import argparse
import hashlib
from pathlib import Path
import sys

FIXTURES = Path(__file__).resolve().parent
sys.path.insert(0, str(FIXTURES))
from studio_samples import BuildError, encoded, generate, verify
from echo_media import png

SEED = 20261215
DIGITS = str.maketrans("0123456789", "零一二三四五六七八九")
LINES = """
白沙钟声起 雨落长椅上 夜车穿山来 台灯映旧窗 旧票藏衣袋 星光照石桥 微风拂芦苇 月色满行囊
海鸟绕高塔 渔灯逐浪去 流萤点河岸 春潮过故乡 书页留花瓣 风铃挂檐下 纸船随水去 铁轨入斜阳
新茶分两盏 雾气遮青瓦 灯下写家信 潮声入梦长 雨霁天将晓 小巷飘花香 钟楼传晚曲 树影过回廊
倒影随风散 候车人渐少 远处汽笛响 归帆入渔港 站牌披薄霜 明朝启程早 售票窗前等 一路看山河
""".split()


def entropy(node):
    return hashlib.sha256(f"{SEED}/{node}".encode("ascii")).digest()


def dialogue(node):
    # A unique five-character search key followed by 19 five-character phrases.
    prefix = f"{node:04d}站".translate(DIGITS)
    return prefix + "".join(LINES[key % len(LINES)] for key in entropy(node)[:19])


def window(node):
    """An indexed PNG with a station skyline and ten lit/unlit identifier lamps."""
    sky = entropy(node)
    rows = [[2 + y // 5 if y < 6 + key % 7 else 1 for key in sky] for y in range(18)]
    for bit in range(10):
        lamp = 9 if node & (1 << bit) else 4
        for y in (13, 14):
            rows[y][3 * bit + 2:3 * bit + 4] = [lamp, lamp]
    return png(rows, 1)


def chapter(index, deep, files):
    # Studio already creates an unlabeled node for the entry of each file.
    # Terminate every unit explicitly, so the outline has no implicit next edges.
    span, count = (1000, 10) if deep else (10, 100)
    start = index * span + 1
    lines = []
    for node in range(start, start + span):
        slot = node - start
        if slot:
            lines.append(f"*s{node:04d}")
        lines.append(f'[set var="f.station" value={node}]')
        if not deep:
            asset = f"assets/bg/window{node:04d}.png"
            files["C/" + asset] = window(node)
            lines.extend([f'[bg storage="{asset}"]', f'[ch text="{dialogue(node)}" chars_per_line=25]', "[p]"])
        if slot == span - 1:
            if index + 1 == count:
                lines.append("[end]")
            else:
                lines.append(f'[jump target="chapter{index + 2:03d}.ks"]')
        elif deep:
            lines.append(f'[jump target="*s{node + 1:04d}"]')
        else:
            # The first choice visits the next station. Other local branches
            # form cycles. The last chapter trades its outgoing jump for a choice.
            extra = 2 + int(slot in (0, 4) or (index == count - 1 and slot == 8))
            others = [i for i in range(start + 1, start + span) if i not in (node, node + 1)]
            order = entropy(node)
            others.sort(key=lambda target: order[target - start])
            lines.append("[select]")
            for target in [node + 1, *others[:extra]]:
                lines.append(f'[sel target="*s{target:04d}" text="S{target:04d}"]')
            lines.append("[endselect]")
    return ("\n".join(lines) + "\n").encode("utf-8")


def payload():
    files, cases = {}, {}
    for case, scripts, scenes in (("C", 100, 1000), ("Deep", 10, 10000)):
        deep = case == "Deep"
        entry = "assets/script/chapter001.ks"
        files[f"{case}/caesura.project.json"] = encoded({
            "entry": entry, "name": "月台深链" if deep else "白沙千站", "version": "1.0", "language": "zh",
        })
        for index in range(scripts):
            files[f"{case}/assets/script/chapter{index + 1:03d}.ks"] = chapter(index, deep, files)
        parts = {key: len(value) for key, value in files.items() if key.startswith(case + "/")}
        cases[case] = dict(entry=entry, scripts=scripts, scenes=scenes, labels=scenes - scripts,
                           edges=scenes - 1 if deep else 3000, cross_file=scripts - 1,
                           han=0 if deep else 100000, assets=0 if deep else 1000,
                           bytes=sum(parts.values()), script_bytes=sum(n for k, n in parts.items() if k.endswith(".ks")))
    records = {key: {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()} for key, data in files.items()}
    files["stress.json"] = encoded({"schema": 1, "task": "S04-5", "seed": SEED, "cases": cases, "files": records})
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--output", type=Path, help="New parent directory for C, Deep and stress.json")
    action.add_argument("--verify", type=Path, help="Read-only comparison against the source and frozen ledger")
    args = parser.parse_args()
    try:
        files = payload()
        digest = hashlib.sha256(files["stress.json"]).hexdigest()
        if args.output:
            generate(args.output.absolute(), files)
        else:
            verify(args.verify.absolute(), files)
            if digest != (FIXTURES / "stress.sha256").read_text(encoding="ascii").strip():
                raise BuildError("The source differs from the frozen stress ledger")
        print("stress.json sha256=" + digest)
    except (BuildError, OSError) as error:
        print("Studio stress: " + str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
