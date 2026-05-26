import json

from django.http import JsonResponse
from django.shortcuts import render
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST


def index(request):
    return render(request, "calculator/index.html")


@csrf_exempt
@require_POST
def compute(request):
    data = json.loads(request.body)
    a = float(data.get("a", 0))
    b = float(data.get("b", 0))
    op = data.get("op", "+")

    ops = {
        "+": lambda x, y: x + y,
        "-": lambda x, y: x - y,
        "*": lambda x, y: x * y,
        "/": lambda x, y: x / y if y != 0 else "Error: division by zero",
    }

    result = ops.get(op, lambda x, y: "Invalid operation")(a, b)
    return JsonResponse({"result": result})
