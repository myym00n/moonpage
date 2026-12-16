import json
import re
import shutil
import unicodedata
from collections import defaultdict
from pathlib import Path


SOURCE = Path(__file__).resolve().parent / "data/lexicon"
HEADWORD = re.compile(r"[a-z][a-z0-9.' -]{0,99}\Z")
POS = re.compile(r"\{([^{}]+)\}")
IPA = re.compile(r"/([^/\r\n]+?)/")
RUSSIAN = re.compile(r"[а-яё]", re.IGNORECASE)


def normalize(word):
    folded = unicodedata.normalize("NFKD", word.lower().replace("’", "'"))
    return "".join(char for char in folded if not unicodedata.combining(char))


def entries():
    words = defaultdict(list)
    with (SOURCE / "en-ru-enwiktionary.txt").open(encoding="utf-8-sig") as file:
        for line in file:
            if line.startswith("#"):
                continue
            left, separator, russian = line.strip().partition(" ::")
            pos = POS.search(left)
            if not separator or pos is None or not RUSSIAN.search(russian):
                continue
            label = left[:pos.start()].strip()
            key = normalize(label)
            if not HEADWORD.fullmatch(key) or not key.isascii():
                continue
            details = left[pos.end():].strip()
            pronunciation = IPA.match(details)
            if pronunciation:
                details = details[pronunciation.end():].strip()
            meaning = " ".join(POS.sub("", IPA.sub("", russian)).split()).strip(" ,;")
            if not RUSSIAN.search(meaning) or len(meaning) > 1600:
                continue
            gloss = details[1:-1] if details.startswith("(") and details.endswith(")") else details
            sense = [pos[1], pronunciation[1] if pronunciation else "", gloss, meaning]
            if sense not in words[key]:
                words[key].append(sense)
    return words


def write_shards(lexicon, words, prefix=""):
    shards = defaultdict(dict)
    for word, senses in sorted(words.items()):
        bucket = "".join(char if "a" <= char <= "z" else "_" for char in normalize(word).ljust(2)[:2])
        senses.sort(key=lambda sense: not sense[1])
        shards[bucket][word] = senses
    for bucket, words_in_bucket in shards.items():
        (lexicon / f"{prefix}{bucket}.json").write_text(json.dumps(words_in_bucket, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (lexicon / f"{prefix}index.json").write_text(json.dumps({"count": len(words), "shards": sorted(shards)}), encoding="utf-8")


def build_lexicon(output):
    lexicon = output / "lexicon"
    lexicon.mkdir(exist_ok=True)
    english = entries()
    with (SOURCE / "es-ru-wikdict.jsonl").open(encoding="utf-8") as file:
        spanish = dict(json.loads(line) for line in file)
    write_shards(lexicon, english)
    write_shards(lexicon, spanish, "es-")
    for original, packaged in (("WIKTIONARY-LICENSE.txt", "LICENSE.txt"), ("FSRS-LICENSE.txt", "FSRS-LICENSE.txt"),
                               ("SOURCES.txt", "SOURCES.txt"), ("WIKDICT-LICENSE.txt", "WIKDICT-LICENSE.txt")):
        shutil.copyfile(SOURCE / original, lexicon / packaged)
    shutil.copyfile(SOURCE.parents[1] / "vendor/ZXING-LICENSE.txt", lexicon / "ZXING-LICENSE.txt")
    print(f"{len(english)} offline English–Russian and {len(spanish)} Spanish–Russian headwords")
