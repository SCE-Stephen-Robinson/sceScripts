import json
from io import BytesIO

from django.http import HttpResponse, JsonResponse
from django.shortcuts import render
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill


def index(request):
    return render(request, "risk_ranking/index.html")


@csrf_exempt
@require_POST
def upload(request):
    file = request.FILES.get("file")
    if not file:
        return JsonResponse({"error": "No file provided"}, status=400)

    if not file.name.endswith(".xlsx"):
        return JsonResponse({"error": "Only .xlsx files are supported"}, status=400)

    try:
        wb = load_workbook(file, data_only=True)
        ws = wb.active

        headers = []
        rows = []

        for row_idx, row in enumerate(ws.iter_rows(values_only=False)):
            row_data = []
            for cell in row:
                value = cell.value
                if value is None:
                    value = ""
                else:
                    value = str(value)

                cell_info = {"value": value}

                if row_idx == 0:
                    headers.append(value if value else f"Column {cell.column}")

                row_data.append(cell_info)
            rows.append(row_data)

        header_row = rows.pop(0) if rows else []

        return JsonResponse({
            "filename": file.name,
            "headers": headers,
            "rows": [[c["value"] for c in row] for row in rows],
            "totalRows": len(rows),
            "totalCols": len(headers),
        })

    except Exception as e:
        return JsonResponse({"error": f"Failed to parse file: {str(e)}"}, status=400)


@csrf_exempt
@require_POST
def download(request):
    from openpyxl.utils import get_column_letter

    data = json.loads(request.body)
    headers = data.get("headers", [])
    rows = data.get("rows", [])
    formats = data.get("formats", {})
    hidden_cols = set(data.get("hiddenCols", []))
    frozen_cols = sorted(data.get("frozenCols", []))
    frozen_rows = data.get("frozenRows", 0)
    filename = data.get("filename", "export.xlsx")

    wb = Workbook()
    ws = wb.active

    for ci, h in enumerate(headers, start=1):
        ws.cell(row=1, column=ci, value=h).font = Font(bold=True)

    for ri, row in enumerate(rows, start=2):
        for ci, val in enumerate(row, start=1):
            cell = ws.cell(row=ri, column=ci, value=val)
            fmt = formats.get(f"{ri - 2},{ci - 1}")
            if fmt:
                cell.font = Font(
                    bold=fmt.get("bold", False),
                    italic=fmt.get("italic", False),
                    underline="single" if fmt.get("underline") else None,
                    color=fmt.get("color", "000000").lstrip("#") if fmt.get("color") else None,
                )
                if fmt.get("bg"):
                    cell.fill = PatternFill(
                        start_color=fmt["bg"].lstrip("#"),
                        end_color=fmt["bg"].lstrip("#"),
                        fill_type="solid",
                    )

    # Auto-fit column widths based on content
    for ci in range(len(headers)):
        col_letter = get_column_letter(ci + 1)
        max_len = len(str(headers[ci]))
        for row in rows:
            if ci < len(row):
                max_len = max(max_len, len(str(row[ci])))
        ws.column_dimensions[col_letter].width = min(max_len + 4, 50)

    # Hide columns
    for ci in hidden_cols:
        col_letter = get_column_letter(ci + 1)
        ws.column_dimensions[col_letter].hidden = True

    # Freeze panes: Excel freezes everything above and to the left of the
    # specified cell. We freeze below the header row (row 1) + any frozen
    # body rows, and to the right of the rightmost frozen column.
    freeze_row = 1 + frozen_rows  # 1 for header
    freeze_col = 0
    if frozen_cols:
        freeze_col = max(frozen_cols) + 1  # +1 because Excel is 1-indexed right-of
    freeze_cell = get_column_letter(freeze_col + 1) + str(freeze_row + 1)
    ws.freeze_panes = freeze_cell

    buf = BytesIO()
    wb.save(buf)
    buf.seek(0)

    response = HttpResponse(
        buf.getvalue(),
        content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    response["Content-Disposition"] = f'attachment; filename="{filename}"'
    return response
