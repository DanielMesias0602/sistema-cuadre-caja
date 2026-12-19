# Sistema de cuadre de caja

## Propósito y contexto

Solución privada desarrollada a medida para una empresa, orientada al control operativo de caja, el registro de movimientos, la conciliación y el cuadre con trazabilidad de evidencias. El sistema reúne los procesos de operación y revisión en una aplicación interna; no se plantea como un producto genérico o de autoservicio.

## Alcance funcional

- Registro y seguimiento de operaciones y comprobantes.
- Administración de pagos, medios de pago, cierres y salidas de caja.
- Conciliación de movimientos, revisión de diferencias, anulaciones y notas de crédito.
- Gestión de evidencias asociadas a las operaciones y apoyo de extracción de información mediante OCR.
- Usuarios, roles, indicadores y reportes para el seguimiento operativo.

## Arquitectura

- **Frontend (`frontend/`):** aplicación web de página única con React y Vite. Organiza las vistas por áreas operativas y consume los servicios del backend.
- **Backend (`backend/`):** API Node.js con Express. Mantiene una separación por rutas, controladores, servicios y repositorios; utiliza PostgreSQL para los datos y Socket.IO para comunicación en tiempo real. Incluye integración de almacenamiento OCI para evidencias.
- **Base de datos (`database/`):** esquema SQL de PostgreSQL para usuarios, roles, operaciones, pagos, cierres, evidencias, conciliaciones y entidades relacionadas.
- **OCR (`ocr-service/`):** componentes Python para reconocimiento de documentos. El servicio Flask/Gunicorn usa PaddleOCR; también existe un worker FastAPI para el flujo RapidOCR. El backend incluye integración con RapidOCR/ONNX para procesamiento relacionado con comprobantes y transferencias.
- **Contenedores:** hay Dockerfiles para backend, frontend y OCR, además de un `docker-compose.yaml` para el servicio backend. La base de datos se describe mediante el esquema del proyecto; el Compose no declara un servicio PostgreSQL.
- **Procesamiento auxiliar:** los scripts `main_ocr_1_7.py` y `main_transferencia_1_11.py` forman parte del soporte de los flujos OCR y transferencia.

## Stack técnico

- **Frontend:** React, Vite, React Router, Axios, Socket.IO Client, Recharts y Tailwind CSS.
- **Backend:** Node.js, Express, Socket.IO, PostgreSQL mediante `pg` y SDK de OCI.
- **OCR y documentos:** Python, Flask, Gunicorn, PaddleOCR, PaddlePaddle, FastAPI, Uvicorn, RapidOCR con ONNX Runtime, OpenCV y PDFium.
- **Contenedores y entrega:** Docker, Docker Compose y Nginx.
- **Almacenamiento:** OCI para evidencias.

## Confidencialidad y gobernanza

Este es un desarrollo privado y a medida. La política del repositorio es mantener el control de versiones libre de información operacional real, RUC, credenciales, claves privadas, tokens, comprobantes y evidencias sensibles. Los ejemplos y fixtures deben usar datos sintéticos y no identificables. La configuración sensible debe gestionarse fuera del código versionado y revisarse antes de compartir cambios o artefactos.
