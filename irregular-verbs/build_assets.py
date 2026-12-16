import argparse
import json
import re
import shutil
from pathlib import Path

from build_lexicon import build_lexicon


ROOT = Path(__file__).resolve().parent
GROUPS = ("core", "extended", "derived")
FORM = re.compile(r"[a-z]+(?:[ -][a-z]+)*\Z")
RELEASE_ASSETS = {
    "index.html", "app.js", "engine.js", "style.css", "card-swipe.css", "card-swipe.js",
    "kindle.html", "kindle.css", "kindle.js", "kindle-study.js", "kindle-dictionary.js",
    "kindle-categories.js", "kindle-quiz.js", "kindle-sentences.js", "fsrs.js",
    "import-preview.css", "import-preview.js", "notebook.html", "notebook.css", "notebook.js",
}
BLANK = "{…}"
PAST_TIME = re.compile(r"\b(?:yesterday|last \w+|in \d{4}|on Friday|at noon)\b")


def contextual_forms(forms, situations):
    examples = [[], [], []]
    for index, (subject, remainder) in enumerate(situations):
        plural = subject.endswith("*")
        subject = subject.rstrip("*")
        auxiliary = "have" if plural else "has"
        modal = "will" if index == 0 else "could"
        past = "yesterday" if index == 0 else "last week"
        examples[0].append(f"{subject} {modal} {BLANK} {remainder}.")
        examples[1].append(f"{subject} {BLANK} {remainder} {past}.")
        perfect = f"already {BLANK} {remainder}" if index == 0 else f"{BLANK} {remainder} before"
        examples[2].append(f"{subject} {auxiliary} {perfect}.")
    return [
        [{"text": example, "answers": forms[form]} for example in choices]
        for form, choices in enumerate(examples)
    ]


def load_translations(group):
    rows = {}
    for line in (ROOT / f"data/ru-{group}.txt").read_text(encoding="utf-8").splitlines():
        base, *fields = line.split("|")
        if base in rows or len(fields) != 6 or not all(fields):
            raise ValueError(f"{group}: invalid Russian entries for {base}")
        rows[base] = fields
    return rows


def contextual_translations(fields):
    first, future, past, second, modal, second_past = fields
    return [
        [f"{first} {future}.", f"{second} {modal}."],
        [f"{first} вчера {past}.", f"{second} на прошлой неделе {second_past}."],
        [f"{first} уже {past}.", f"{second} уже {second_past}."],
    ]


def explain_form(example, form):
    sentence = example["text"].replace("’", "'")
    prefix = sentence.split(BLANK)[0].strip().lower()
    answer = " / ".join(example["answers"])
    if form == 0:
        modal = re.search(r"\b(will|could|can|might|should)\b|'ll\b", prefix)
        if modal:
            return f"После модального «{modal[1] or 'will'}» нужна начальная форма (V1): {answer}."
        if prefix == "let's":
            return f"После «let’s» нужна начальная форма (V1): {answer}."
        if prefix.endswith(" to"):
            return f"После «to» здесь нужен инфинитив (V1): {answer}."
        if prefix == "please":
            return f"Это просьба в повелительной форме. Глагол ставится в V1: {answer}."
        if prefix == "i usually":
            return f"«Usually» указывает на привычку. В Present Simple с «I» используется V1: {answer}."
    elif form == 1:
        if prefix == "maya" and example["answers"] == ["was"]:
            return "«Yesterday» указывает на Past Simple. Подлежащее «Maya» в единственном числе, поэтому нужна форма was (V2)."
        if prefix == "we" and example["answers"] == ["were"]:
            return "«Last year» указывает на Past Simple. С местоимением «we» нужна форма were (V2)."
        clue = PAST_TIME.search(sentence)
        reason = f"«{clue[0]}» указывает на прошлое." if clue else "В предложении речь о прошлом."
        return f"{reason} В Past Simple нужна V2: {answer}."
    else:
        auxiliary = re.search(r"\b(has|have)\b|'ve\b", prefix)
        if auxiliary:
            clue = auxiliary[1] or "’ve (have)"
            return f"«{clue}» образует Present Perfect. Здесь нужно причастие прошедшего времени (V3): {answer}."
    raise ValueError(f"No grammar explanation for {sentence}")


def build_bank():
    exceptions = json.loads((ROOT / "data/examples.json").read_text(encoding="utf-8"))
    translated_exceptions = json.loads((ROOT / "data/ru-examples.json").read_text(encoding="utf-8"))
    if exceptions.keys() != translated_exceptions.keys():
        raise ValueError("Custom translations must match custom examples")
    result = []
    seen = set()
    for group in GROUPS:
        translations = load_translations(group)
        for line_num, line in enumerate((ROOT / f"data/{group}.txt").read_text(encoding="utf-8").splitlines(), 1):
            fields = line.strip().split("|")
            if len(fields) not in (8, 9):
                raise ValueError(f"{group}:{line_num} needs eight or nine fields")
            base, past, participle, meaning, first, first_tail, second, second_tail, *note = fields
            forms = [[base], past.split("/"), participle.split("/")]
            if base in seen or not all(FORM.fullmatch(answer) for variants in forms for answer in variants):
                raise ValueError(f"Bad spelling or duplicate at {group}:{line_num}: {base}")
            if not all((meaning, first, first_tail, second, second_tail)):
                raise ValueError(f"Missing material for {base}")
            seen.add(base)
            if base in exceptions:
                examples = [
                    [{"text": item, "answers": forms[form]} if isinstance(item, str) else item for item in choices]
                    for form, choices in enumerate(exceptions.pop(base))
                ]
                russian = translated_exceptions.pop(base)
            else:
                examples = contextual_forms(forms, ((first, first_tail), (second, second_tail)))
                if base not in translations:
                    raise ValueError(f"Missing Russian examples for {base}")
                russian = contextual_translations(translations.pop(base))
            if len(examples) != 3 or len(russian) != 3:
                raise ValueError(f"{base} must have examples and translations for each form")
            for form, (choices, translated) in enumerate(zip(examples, russian)):
                if len(choices) < 2 or len(choices) != len(translated):
                    raise ValueError(f"{base} must have at least two translated examples for V{form + 1}")
                for example, translation in zip(choices, translated):
                    if (example["text"].count(BLANK) != 1 or not example["answers"]
                            or not set(example["answers"]) <= set(forms[form])):
                        raise ValueError(f"Invalid example for {base}: {example}")
                    if not re.search(r"[А-Яа-яЁё]", translation) or BLANK in translation:
                        raise ValueError(f"Invalid translation for {base}: {translation}")
                    example["translation"] = translation
                    example["explanation"] = explain_form(example, form)
            if len({item["text"] for choices in examples for item in choices}) != sum(map(len, examples)):
                raise ValueError(f"Repeated example for {base}")
            result.append({
                "id": base, "forms": forms, "meaning": meaning, "group": group,
                "examples": examples, "note": note[0] if note else "",
            })
        if translations:
            raise ValueError(f"Translations without an example in {group}: {', '.join(translations)}")
    if exceptions:
        raise ValueError(f"Examples without a verb: {', '.join(exceptions)}")
    return sorted(result, key=lambda verb: verb["id"])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output
    output.mkdir(parents=True, exist_ok=True)
    bank = build_bank()
    for name in sorted(RELEASE_ASSETS):
        shutil.copyfile(ROOT / "web" / name, output / name)
    shutil.copyfile(ROOT.parent / "web/theme.js", output / "theme.js")
    payload = json.dumps(bank, ensure_ascii=False, separators=(",", ":"))
    (output / "bank.js").write_text(f"window.VERB_BANK={payload};\n", encoding="utf-8")
    print(f"{len(bank)} verbs, {sum(len(group) for verb in bank for group in verb['examples'])} contexts")
    build_lexicon(output)


if __name__ == "__main__":
    main()
