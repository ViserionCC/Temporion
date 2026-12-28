"""Gemeinsame Fixtures für die Excel-Tests."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

EXCEL_DIR = Path(__file__).resolve().parents[1]
PROJECT_ROOT = EXCEL_DIR.parent
if str(EXCEL_DIR) not in sys.path:
    sys.path.insert(0, str(EXCEL_DIR))

TEMPLATE = EXCEL_DIR / "templates" / "Arbeitszeitaufzeichnung_Vorlage.xlsx"
ORIGINAL_TEMPLATE = PROJECT_ROOT / "Arbeitszeitaufzeichung_Vorlage.xlsx"
OLD_2025 = PROJECT_ROOT / "Arbeitszeiten_2025.xlsx"
OLD_2026 = PROJECT_ROOT / "Arbeitszeiten_2026.xlsx"


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.fixture(scope="session")
def output_dir(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Eigenes Verzeichnis je Lauf, damit parallele Läufe sich nicht stören (QA-Befund B-2)."""
    return tmp_path_factory.mktemp("excel-output")


@pytest.fixture(scope="session", autouse=True)
def protected_files_unchanged():
    """Vorlage und Alt-Dateien dürfen durch keinen Test verändert werden."""
    files = [p for p in (TEMPLATE, ORIGINAL_TEMPLATE, OLD_2025, OLD_2026) if p.exists()]
    before = {p: sha256(p) for p in files}
    yield
    for p in files:
        assert sha256(p) == before[p], f"Geschützte Datei wurde verändert: {p.name}"


def run_cli(args: list[str], stdin: bytes | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, str(EXCEL_DIR / "azb_excel" / "cli.py"), *args],
        input=stdin, capture_output=True, timeout=120, cwd=str(PROJECT_ROOT),
    )


def soffice_path() -> str | None:
    for cand in (shutil.which("soffice"), shutil.which("libreoffice"),
                 r"C:\Program Files\LibreOffice\program\soffice.exe",
                 "/usr/bin/soffice", "/Applications/LibreOffice.app/Contents/MacOS/soffice"):
        if cand and os.path.exists(cand):
            return cand
    return None


def dumps(data) -> bytes:
    return json.dumps(data, ensure_ascii=False).encode("utf-8")
