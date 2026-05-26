from django.shortcuts import render
from hub.registry import TOOLS


def dashboard(request):
    return render(request, "hub/dashboard.html", {"tools": TOOLS})
