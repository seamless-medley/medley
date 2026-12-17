FROM nvidia/cuda:12.6.3-base-ubuntu24.04 AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    curl \
    python3 \
    python3-pip \
    && rm -rf /var/lib/apt/lists/*

# CUDA torch — must come before demucs to avoid pulling CPU wheels
RUN pip install --no-cache-dir --break-system-packages torch torchaudio --index-url https://download.pytorch.org/whl/cu126

# demucs + remaining deps
RUN pip install --no-cache-dir --break-system-packages \
    "demucs @ git+https://github.com/seamless-medley/demucs@fix/numpy-dep" \
    "numpy>=2.0" \
    scipy \
    av \
    "websockets>=14" \
    rich


FROM nvidia/cuda:12.6.3-base-ubuntu24.04

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    && rm -rf /var/lib/apt/lists/*

RUN ln -sf python3 /usr/bin/python

COPY --from=builder /usr/lib/python3 /usr/lib/python3
COPY --from=builder /usr/local/lib /usr/local/lib
COPY --from=builder /usr/local/bin /usr/local/bin

# Pre-download htdemucs model weights during build
RUN ffmpeg -f lavfi -i anullsrc=r=44100:cl=stereo -t 1 /tmp/dummy.mp3 && \
    demucs --two-stems=vocals --mp3 --out /tmp/demucs-out /tmp/dummy.mp3 ; \
    rm -rf /tmp/dummy.mp3 /tmp/demucs-out

ARG STEMIA_VERSION=unknown
ENV STEMIA_VERSION=$STEMIA_VERSION

WORKDIR /app
COPY src/ ./

ENTRYPOINT ["python", "stemia.py"]
