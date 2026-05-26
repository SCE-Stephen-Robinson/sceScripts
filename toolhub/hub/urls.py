from django.urls import path
from hub import views

urlpatterns = [
    path("", views.dashboard, name="dashboard"),
]
