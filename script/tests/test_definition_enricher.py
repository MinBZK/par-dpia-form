"""Tests for the definition_enricher pipeline script.

Covers the core enrichment behavior:
- term injection wraps a known term with the aiv-definition span,
- case-insensitive matching for normal terms,
- all-uppercase terms (e.g. "DAT") only match uppercase occurrences,
- terms inside existing HTML tags / URLs are not enriched,
- definition/toelichting/voorbeelden fields are HTML-escaped before they are
  interpolated into tooltip markup (stored-XSS guard for synced content),
- the brackets around a reference to another term are left out of the tooltip,
- once_per_page injects a repeated term only once per top-level deel, while
  the default mode enriches every occurrence.
"""

from definition_enricher import (
    TERM_OPEN_TAG,
    create_term_map,
    inject_terms,
    process_dpia,
    process_tasks,
)


def make_begrippenkader(*definitions):
    """Build a minimal begrippenkader dict from (term, definition) pairs."""
    return {
        "definitions": [
            {"id": term.lower(), "term": term, "definition": defn} for term, defn in definitions
        ]
    }


# --- create_term_map -------------------------------------------------------


def test_create_term_map_lowercases_keys_and_keeps_display_term():
    term_map = create_term_map(make_begrippenkader(("Persoonsgegeven", "een gegeven")))

    assert "persoonsgegeven" in term_map
    entry = term_map["persoonsgegeven"]
    assert entry["term"] == "Persoonsgegeven"  # original capitalization preserved
    assert entry["definition"] == "een gegeven"
    assert entry["is_alternatief_term"] is False


def test_create_term_map_registers_meervoudsvormen_and_alt_spellingen():
    begrippenkader = {
        "definitions": [
            {
                "id": "persoonsgegeven",
                "term": "Persoonsgegeven",
                "definition": "een gegeven",
                "metadata": {
                    "meervoudsvormen": ["persoonsgegevens"],
                    "alternatieve_spellingen": ["persoons-gegeven"],
                },
            }
        ]
    }
    term_map = create_term_map(begrippenkader)

    assert term_map["persoonsgegevens"]["is_meervoudsvorm"] is True
    assert term_map["persoonsgegevens"]["hoofdterm"] == "Persoonsgegeven"
    assert term_map["persoons-gegeven"]["is_alternatief_spelling"] is True


# --- inject_terms: basic wrapping -----------------------------------------


def test_inject_terms_wraps_known_term_once():
    term_map = create_term_map(make_begrippenkader(("persoonsgegeven", "een gegeven")))

    result = inject_terms("Dit is een persoonsgegeven hier.", term_map)

    assert TERM_OPEN_TAG + "persoonsgegeven" in result
    assert "een gegeven" in result
    # Exactly one enrichment span was added.
    assert result.count(TERM_OPEN_TAG) == 1


def test_inject_terms_gives_the_term_a_role_and_hides_the_panel_from_its_name():
    term_map = create_term_map(make_begrippenkader(("persoonsgegeven", "een gegeven")))

    result = inject_terms("Een persoonsgegeven.", term_map)

    assert 'role="button"' in TERM_OPEN_TAG
    assert '<span class="aiv-definition-text" aria-hidden="true">een gegeven' in result


def test_inject_terms_is_case_insensitive_for_normal_terms():
    term_map = create_term_map(make_begrippenkader(("Persoonsgegeven", "een gegeven")))

    result = inject_terms("Het PERSOONSGEGEVEN telt.", term_map)

    # Matched even though the casing differs, and the original casing is kept.
    assert TERM_OPEN_TAG + "PERSOONSGEGEVEN" in result


def test_inject_terms_leaves_unknown_text_untouched():
    term_map = create_term_map(make_begrippenkader(("persoonsgegeven", "een gegeven")))

    original = "Hier staat niets bijzonders."
    assert inject_terms(original, term_map) == original


def test_inject_terms_matches_term_ending_in_parenthesis():
    # A term that ends in ")" has no word boundary after it, so a plain \b...\b
    # pattern never matches it and the shorter overlapping term wins instead.
    term_map = create_term_map(
        make_begrippenkader(
            ("Lijst EDPB", "de lijst"),
            ("Lijst EDPB: Mensen beoordelen (evaluatie of scoring)", "het criterium"),
        )
    )

    result = inject_terms("Lijst EDPB: Mensen beoordelen (evaluatie of scoring)", term_map)

    assert (
        '>Lijst EDPB: Mensen beoordelen (evaluatie of scoring)<span class="aiv-definition-text"'
        in result
    )
    assert "het criterium" in result
    assert "de lijst" not in result


def test_inject_terms_does_not_match_term_inside_a_longer_word():
    term_map = create_term_map(make_begrippenkader(("Besluit (Awb)", "een besluit")))

    assert inject_terms("Een Besluit (Awb)x hier.", term_map) == "Een Besluit (Awb)x hier."


# --- inject_terms: all-uppercase terms ------------------------------------


def test_uppercase_term_only_matches_uppercase():
    term_map = create_term_map(make_begrippenkader(("DAT", "De Algemene Term")))

    # Uppercase occurrence IS enriched.
    upper = inject_terms("Wij gebruiken DAT systeem.", term_map)
    assert TERM_OPEN_TAG + "DAT" in upper

    # The common Dutch word "dat" is NOT enriched.
    lower = inject_terms("Wij weten dat dit werkt.", term_map)
    assert "aiv-definition" not in lower


# --- inject_terms: HTML / URL protection ----------------------------------


def test_inject_terms_does_not_enrich_inside_html_tag_or_url():
    term_map = create_term_map(make_begrippenkader(("dpia", "een beoordeling")))

    # The term appears inside an <a href> URL and link text.
    text = 'Zie <a href="https://example.com/dpia-info">de uitleg</a> hier.'
    result = inject_terms(text, term_map)

    # The "dpia" inside the href attribute must NOT be wrapped.
    assert "aiv-definition" not in result
    # The link is left intact.
    assert 'href="https://example.com/dpia-info"' in result


def test_inject_terms_keeps_terms_out_of_link_text():
    term_map = create_term_map(make_begrippenkader(("dpia", "een beoordeling")))

    text = 'Lees het <a href="https://example.com">Model DPIA</a>. Een DPIA helpt.'
    result = inject_terms(text, term_map)

    # A button inside a link is nested interactive content: only the term
    # outside the link is enriched.
    assert '<a href="https://example.com">Model DPIA</a>' in result
    assert result.count(TERM_OPEN_TAG) == 1
    assert TERM_OPEN_TAG + "DPIA" in result.split("</a>", 1)[1]


def test_inject_terms_does_not_double_wrap_existing_definition_span():
    term_map = create_term_map(make_begrippenkader(("term", "uitleg")))

    pre_enriched = (
        '<span class="aiv-definition">term<span class="aiv-definition-text">uitleg</span></span>'
    )
    result = inject_terms(pre_enriched, term_map)

    # Already-enriched markup is left exactly as it was: no second wrap, and
    # no rewrite of spans that predate the tabindex.
    assert result == pre_enriched
    assert result.count("aiv-definition-text") == 1


def test_inject_terms_escapes_html_in_definition_fields():
    """Begrippenkader content is synced from external sources: raw HTML in
    definition, toelichting or voorbeelden must end up escaped, never as
    markup in the generated JSON (stored-XSS guard)."""
    begrippenkader = {
        "definitions": [
            {
                "id": "cloud",
                "term": "cloud",
                "definition": "<img src=x onerror=alert(1)>",
                "metadata": {
                    "toelichting": "<script>exfiltreer()</script>",
                    "voorbeelden": ["<b>vet</b>", "gewoon voorbeeld"],
                },
            }
        ]
    }
    term_map = create_term_map(begrippenkader)

    result = inject_terms("Wij gebruiken de cloud.", term_map)

    # The tooltip markup itself is still produced...
    assert TERM_OPEN_TAG + "cloud" in result
    # ...but the externally sourced fields are escaped, not raw HTML.
    assert "<img" not in result
    assert "<script>" not in result
    assert "&lt;img src=x onerror=alert(1)&gt;" in result
    assert "&lt;script&gt;exfiltreer()&lt;/script&gt;" in result
    assert "&lt;b&gt;vet&lt;/b&gt;; gewoon voorbeeld" in result


# --- once_per_page via process_tasks --------------------------------------


def _deel_with_repeated_term():
    """A single top-level deel (page) whose subtasks repeat the same term."""
    return [
        {
            "id": "1",
            "task": "Deel 1",
            "description": "Intro",
            "tasks": [
                {"id": "1.1", "task": "Een persoonsgegeven hier", "description": ""},
                {
                    "id": "1.2",
                    "task": "Nog een persoonsgegeven daar",
                    "description": "",
                },
            ],
        }
    ]


def test_once_per_page_false_enriches_every_occurrence():
    term_map = create_term_map(make_begrippenkader(("persoonsgegeven", "een gegeven")))

    result = process_tasks(_deel_with_repeated_term(), term_map, level=0, once_per_page=False)
    subtasks = result[0]["tasks"]

    assert "aiv-definition" in subtasks[0]["task"]
    assert "aiv-definition" in subtasks[1]["task"]


def test_once_per_page_true_enriches_only_first_occurrence_per_deel():
    term_map = create_term_map(make_begrippenkader(("persoonsgegeven", "een gegeven")))

    result = process_tasks(_deel_with_repeated_term(), term_map, level=0, once_per_page=True)
    subtasks = result[0]["tasks"]

    # First occurrence enriched, second left alone (same page).
    assert "aiv-definition" in subtasks[0]["task"]
    assert "aiv-definition" not in subtasks[1]["task"]


def test_once_per_page_true_resets_between_deels():
    term_map = create_term_map(make_begrippenkader(("persoonsgegeven", "een gegeven")))

    two_deels = [
        {
            "id": "1",
            "description": "Deel 1",
            "tasks": [
                {"id": "1.1", "task": "persoonsgegeven een", "description": ""},
            ],
        },
        {
            "id": "2",
            "description": "Deel 2",
            "tasks": [
                {"id": "2.1", "task": "persoonsgegeven twee", "description": ""},
            ],
        },
    ]

    result = process_tasks(two_deels, term_map, level=0, once_per_page=True)

    # Each deel starts fresh, so the term is enriched once in each.
    assert "aiv-definition" in result[0]["tasks"][0]["task"]
    assert "aiv-definition" in result[1]["tasks"][0]["task"]


def test_process_dpia_enriches_top_level_description():
    term_map = create_term_map(make_begrippenkader(("persoonsgegeven", "een gegeven")))

    dpia = {
        "name": "DPIA",
        "description": "Een persoonsgegeven in de intro.",
        "tasks": [],
    }
    result = process_dpia(dpia, term_map)

    assert "aiv-definition" in result["description"]


def make_option_task(option, task_type="radio_option"):
    """Wrap one option in the deel/task nesting process_tasks expects."""
    return [
        {
            "id": "1",
            "task": "Deel",
            "type": ["task_group"],
            "tasks": [
                {
                    "id": "1.1",
                    "task": "Wie verwerkt?",
                    "type": [task_type],
                    "options": [option],
                }
            ],
        }
    ]


def test_option_value_stays_plain_and_generated_label_carries_the_definition():
    term_map = create_term_map(make_begrippenkader(("verwerker", "een partij")))

    tasks = make_option_task({"value": "De verwerker doet dit"})
    option = process_tasks(tasks, term_map)[0]["tasks"][0]["options"][0]

    assert option["value"] == "De verwerker doet dit"
    assert "aiv-definition" in option["label"]


def test_option_label_from_the_source_is_enriched_in_place():
    term_map = create_term_map(make_begrippenkader(("verwerker", "een partij")))

    tasks = make_option_task(
        {"value": "ja", "label": "De verwerker doet dit"}, task_type="checkbox_option"
    )
    option = process_tasks(tasks, term_map)[0]["tasks"][0]["options"][0]

    assert option["value"] == "ja"
    assert "aiv-definition" in option["label"]


def test_non_string_option_value_gets_no_generated_label():
    term_map = create_term_map(make_begrippenkader(("verwerker", "een partij")))

    tasks = make_option_task({"value": True})
    option = process_tasks(tasks, term_map)[0]["tasks"][0]["options"][0]

    assert option == {"value": True}


def test_dependency_condition_value_is_left_alone():
    term_map = create_term_map(make_begrippenkader(("verwerker", "een partij")))

    tasks = [
        {
            "id": "1",
            "task": "Deel",
            "type": ["task_group"],
            "tasks": [
                {
                    "id": "1.1",
                    "task": "Toelichting",
                    "type": ["open_text"],
                    "dependencies": [
                        {
                            "type": "conditional",
                            "condition": {
                                "id": "1.0",
                                "operator": "contains",
                                "value": "De verwerker doet dit",
                            },
                            "action": "show",
                        }
                    ],
                }
            ],
        }
    ]
    condition = process_tasks(tasks, term_map)[0]["tasks"][0]["dependencies"][0]["condition"]

    assert condition["value"] == "De verwerker doet dit"


def test_brackets_around_references_are_left_out_of_the_tooltip_only():
    begrippenkader = make_begrippenkader(
        ("pre-scan", "Bepaalt of een [gegevensverwerking\npersoonsgegevens] een [DPIA] vraagt.")
    )
    begrippenkader["definitions"][0]["metadata"] = {"toelichting": "Zie [DPIA status: Akkoord]."}

    result = inject_terms("Vul de pre-scan in [optioneel].", create_term_map(begrippenkader))

    assert "Bepaalt of een gegevensverwerking\npersoonsgegevens een DPIA vraagt." in result
    assert "<strong>Toelichting</strong>: Zie DPIA status: Akkoord." in result
    assert result.endswith("</span></span> in [optioneel].")
