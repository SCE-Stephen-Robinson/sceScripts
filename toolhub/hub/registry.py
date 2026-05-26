"""
Tool registry — the single source of truth for every tool on the dashboard.

To add a new tool:
  1. Create a Django app under tools/ (e.g. tools/my_tool/)
  2. Wire its urls.py into config/urls.py
  3. Add an entry to TOOLS below
"""

TOOLS = [
    {
        "name": "Calculator",
        "description": "Basic arithmetic calculator",
        "icon": "fa-calculator",
        "url": "/tools/calculator/",
    },
    {
        "name": "Risk Ranking",
        "description": "Upload and manipulate XLSX spreadsheets with formatting, conditional rules, and more",
        "icon": "fa-table-columns",
        "url": "/tools/risk-ranking/",
    },
]
