"""
Kommandozeile des Excel-Moduls (wird vom Backend als Kindprozess gestartet).

  python excel/azb_excel/cli.py export            < eingabe.json   (schreibt outputPath)
  python excel/azb_excel/cli.py import DATEI.xlsx [DATEI2.xlsx …]  (JSON auf stdout)

Exit-Codes: 0 = ok, 2 = fachlicher Fehler (Meldung auf stderr, Präfix "EXCEL_ERROR: "),
            1 = interner Fehler (nur Fehlertyp auf stderr, keine Daten), 64 = falscher Aufruf.
"""
from __future__ import annotations

import os
import sys

if __package__ in (None, ""):
    # Direkter Aufruf als Skript: Paketverzeichnis (excel/) in den Suchpfad aufnehmen
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from azb_excel import export as _export  # noqa: E402
from azb_excel import importer as _importer  # noqa: E402
from azb_excel import custom as _custom  # noqa: E402
from azb_excel.common import write_stream  # noqa: E402


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if not args or args[0] not in ("export", "import", "custom-export", "custom-inspect"):
        write_stream(sys.stderr, "Aufruf: cli.py export < eingabe.json | cli.py import DATEI.xlsx …\n")
        return 64
    if args[0] == "export":
        return _export.main([])
    if args[0] == "custom-export":
        return _custom.main(["export"])
    if args[0] == "custom-inspect":
        return _custom.main(["inspect", *args[1:]])
    return _importer.main(args[1:])


if __name__ == "__main__":
    sys.exit(main())
