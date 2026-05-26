from django.urls import path, include

urlpatterns = [
    path("", include("hub.urls")),
    path("tools/calculator/", include("tools.calculator.urls")),
    path("tools/risk-ranking/", include("tools.risk_ranking.urls")),
]
