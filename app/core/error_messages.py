"""
Turn validation errors into messages a person filling the form can act on.

Pydantic reports problems as a location tuple plus a machine error type, e.g.
``(('education', 0, 'year'), 'string_too_long', {'max_length': 10})``. Users
should instead see "Education, entry 1 → Year: keep this to 10 characters or
fewer (you have 14)."

``friendly_errors`` returns a list of dicts the front-end error popup renders:

    {
        "section": "Education",          # heading shown in the popup
        "section_id": "education-section", # DOM id of the form section, if known
        "field": "education[0][year]",   # form input name, if it can be derived
        "message": "Education, entry 1 → Year: keep this to 10 characters ...",
    }
"""
from typing import Any, Dict, Iterable, List, Optional, Tuple

# Model list key -> (label shown to user, form section DOM id, form name prefix)
SECTIONS: Dict[str, Tuple[str, str, Optional[str]]] = {
    "personal_info": ("Personal Information", "personal-info-section", None),
    "summary": ("Professional Summary", "summary-section", None),
    "education": ("Education", "education-section", "education"),
    "education_entries": ("Education", "education-section", "education"),
    "work_experience": ("Work Experience", "work-experience-section", "work_experience"),
    "internships": ("Internships", "internships-section", "internships"),
    "achievements": ("Scholastic Achievements", "achievements-section", "achievements"),
    "certifications": ("Certifications", "certifications-section", "certifications"),
    "publications": ("Publications", "publications-section", "publications"),
    "projects": ("Key Projects", "projects-section", "projects"),
    "positions_of_responsibility": ("Positions of Responsibility", "positions-section", "positions"),
    "extracurricular": ("Extra Curricular Activities", "extracurricular-section", None),
    "languages": ("Languages", "languages-section", None),
    "technical_skills": ("Technical Skills", "skills-section", None),
    "custom_sections": ("Custom Sections", None, None),
    "font_settings": ("Font Settings", None, None),
}

FIELD_LABELS: Dict[str, str] = {
    "full_name": "Full Name",
    "highest_education": "Highest Education",
    "city": "City",
    "phone": "Phone",
    "email": "Email",
    "github": "GitHub",
    "linkedin": "LinkedIn",
    "qualification": "Qualification",
    "stream": "Stream",
    "institute": "Institute",
    "year": "Year",
    "cgpa": "CGPA/%",
    "company": "Company",
    "position": "Position",
    "role": "Role",
    "club": "Club / Organisation",
    "duration": "Duration",
    "description": "Description",
    "title": "Title",
    "subtitle": "Subtitle",
    "type": "Type",
    "repo_link": "Repository Link",
    "points": "Bullet points",
    "name": "Section name",
    "programming_languages": "Programming Languages",
    "web_technologies": "Web Technologies",
    "database_management": "Database Management",
    "tools_and_technologies": "Tools and Technologies",
    "entries": "Entries",
    "rows": "Rows",
    "columns": "Columns",
}

# Personal-info fields are top-level inputs named after the field itself.
_PERSONAL_INPUTS = {"full_name", "highest_education", "city", "phone", "email", "github", "linkedin"}


def _plural(n: int, word: str) -> str:
    return f"{n} {word}" + ("" if n == 1 else "s")


def _describe(err_type: str, ctx: Dict[str, Any], value: Any, is_list: bool) -> str:
    """Plain-language explanation for one pydantic error type."""
    if err_type == "string_too_long":
        limit = ctx.get("max_length")
        have = f" (you have {len(value)})" if isinstance(value, str) else ""
        return f"keep this to {_plural(limit, 'character')} or fewer{have}."
    if err_type == "string_too_short":
        return f"this needs at least {_plural(ctx.get('min_length'), 'character')}."
    if err_type == "too_long":
        limit = ctx.get("max_length")
        what = "items" if is_list else "entries"
        have = f" (you have {len(value)})" if isinstance(value, (list, tuple)) else ""
        return f"you can add at most {limit} {what} here{have}. Please remove the extras."
    if err_type == "too_short":
        return f"please add at least {ctx.get('min_length')}."
    if err_type == "missing":
        return "this is required. Please fill it in."
    if err_type in ("string_type", "list_type", "dict_type", "model_type"):
        return "this value isn't in the expected format. Try clearing it and typing it again."
    if err_type in ("value_error", "assertion_error"):
        msg = str(ctx.get("error", "")).strip()
        return (msg[0].lower() + msg[1:] if msg else "this value isn't valid.").rstrip(".") + "."
    return "this value isn't valid. Please check it and try again."


def _locate(loc: Tuple[Any, ...]) -> Tuple[str, Optional[str], Optional[str], str]:
    """Return (section label, section DOM id, form input name, human location)."""
    if not loc:
        return "Your CV", None, None, "Your CV"

    head = loc[0]
    label, section_id, prefix = SECTIONS.get(str(head), (str(head).replace("_", " ").title(), None, None))
    rest = list(loc[1:])
    parts: List[str] = [label]
    field_name: Optional[str] = None

    if head == "personal_info" and rest:
        fname = str(rest[0])
        parts.append(FIELD_LABELS.get(fname, fname.replace("_", " ").title()))
        if fname in _PERSONAL_INPUTS:
            field_name = fname
        return label, section_id, field_name, " → ".join(parts)

    if head == "summary":
        return label, section_id, "summary", label

    if head == "technical_skills" and rest:
        cat = str(rest[0])
        parts.append(FIELD_LABELS.get(cat, cat.replace("_", " ").title()))
        return label, section_id, None, " → ".join(parts)

    if head == "custom_sections" and rest and isinstance(rest[0], int):
        parts = [f"Custom section {rest[0] + 1}"]
        rest = rest[1:]
        while rest:
            item = rest.pop(0)
            if isinstance(item, int):
                parts[-1] += f", entry {item + 1}"
            else:
                parts.append(FIELD_LABELS.get(str(item), str(item).replace("_", " ").title()))
        return "Custom Sections", None, None, " → ".join(parts)

    # List sections: (section, index, field[, point index])
    if rest and isinstance(rest[0], int):
        idx = rest[0]
        parts[0] = f"{label}, entry {idx + 1}"
        if len(rest) > 1:
            fname = str(rest[1])
            parts.append(FIELD_LABELS.get(fname, fname.replace("_", " ").title()))
            if prefix and fname != "points":
                field_name = f"{prefix}[{idx}][{fname}]"
            if fname == "points" and len(rest) > 2 and isinstance(rest[2], int):
                parts[-1] = f"Bullet point {rest[2] + 1}"
    elif rest:
        parts.extend(FIELD_LABELS.get(str(r), str(r)) for r in rest if not isinstance(r, int))

    return label, section_id, field_name, " → ".join(parts)


def friendly_errors(errors: Iterable[Dict[str, Any]]) -> List[Dict[str, Optional[str]]]:
    """Convert pydantic ``exc.errors()`` output into user-facing messages."""
    result: List[Dict[str, Optional[str]]] = []
    seen = set()
    for err in errors:
        loc = tuple(x for x in err.get("loc", ()) if x not in ("body", "query", "path"))
        section, section_id, field, where = _locate(loc)
        value = err.get("input")
        is_list = bool(loc) and loc[-1] in (
            "points", "extracurricular", "languages", "programming_languages",
            "web_technologies", "database_management", "tools_and_technologies",
        )
        message = f"{where}: {_describe(err.get('type', ''), err.get('ctx') or {}, value, is_list)}"
        if message in seen:
            continue
        seen.add(message)
        result.append({"section": section, "section_id": section_id, "field": field, "message": message})
    return result
