FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HOME=/home/app \
    TESSERACT_PATH=/usr/bin/tesseract

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        libgl1 \
        libglib2.0-0 \
        libgomp1 \
        libsm6 \
        libxext6 \
        libxrender1 \
        poppler-utils \
        tesseract-ocr \
        tesseract-ocr-eng \
        tesseract-ocr-khm \
    && rm -rf /var/lib/apt/lists/*

COPY ai_service/requirements.txt /tmp/requirements.txt
RUN python -m pip install --no-cache-dir --retries 3 -r /tmp/requirements.txt

COPY ai_service/app/ /app/app/
COPY ai_service/mrz_parser.py /app/mrz_parser.py

RUN groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --create-home app \
    && mkdir -p /home/app/.paddlex /home/app/.paddleocr \
    && chown -R app:app /home/app /app

USER app

EXPOSE 8001

CMD ["python", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
