from django.urls import path
from tools.calculator import views

urlpatterns = [
    path("", views.index, name="calculator"),
    path("compute/", views.compute, name="calculator_compute"),
]
