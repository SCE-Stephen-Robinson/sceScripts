# Tool Hub

A Django-based internal tool hub for the company. Each tool lives as its own
Django app under `tools/` and is registered on the dashboard via `hub/registry.py`.

## Quick start

```bash
cd toolhub
python -m venv .venv
.venv\Scripts\activate        # Windows
pip install -r requirements.txt
python manage.py runserver
```

Open http://127.0.0.1:8000 in your browser.

## Adding a new tool

1. Create a new app folder: `tools/my_tool/`
2. Add the required files (`__init__.py`, `apps.py`, `views.py`, `urls.py`)
3. Create a template in `templates/my_tool/`
4. Register the app in `config/settings.py` → `INSTALLED_APPS`
5. Wire the URLs in `config/urls.py`
6. Add a card entry in `hub/registry.py` → `TOOLS`

## Project structure

```
toolhub/
├── manage.py                   # Django entry point
├── config/                     # Project settings & root URL config
│   ├── settings.py
│   ├── urls.py
│   └── wsgi.py
├── hub/                        # Dashboard app
│   ├── registry.py             # Tool registry (drives the dashboard grid)
│   ├── views.py
│   └── urls.py
├── tools/                      # One sub-folder per tool
│   └── calculator/             # Example tool
│       ├── apps.py
│       ├── views.py
│       └── urls.py
├── templates/                  # All HTML templates
│   ├── base.html
│   ├── hub/dashboard.html
│   └── calculator/index.html
└── static/
    └── css/style.css
```
