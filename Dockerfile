FROM python:3.12-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends poppler-utils \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
ENV HOST=0.0.0.0
EXPOSE 8080
CMD ["python3", "server.py"]
