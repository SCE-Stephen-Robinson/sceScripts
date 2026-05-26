from django.urls import path
from tools.risk_ranking import views

urlpatterns = [
    path("", views.index, name="risk_ranking"),
    path("upload/", views.upload, name="risk_ranking_upload"),
    path("download/", views.download, name="risk_ranking_download"),
]
