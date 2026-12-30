FROM node:24-bookworm-slim AS node
WORKDIR /deps
ARG NPM_REGISTRY=https://registry.npmmirror.com
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund --registry="${NPM_REGISTRY}"

FROM python:3.11-bookworm
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
ARG PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/
COPY server/vad/requirements.txt /app/requirements.txt
RUN python -m pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: \
    -i "${PIP_INDEX_URL}" --extra-index-url https://pypi.org/simple -r requirements.txt
RUN useradd --create-home --uid 10001 miluo && install -d -m 700 -o miluo -g miluo /persist
COPY --from=node /deps/node_modules ./node_modules
COPY server ./server
COPY dist ./dist
COPY serve.mjs code.mjs package.json ./
USER miluo
RUN node --check serve.mjs && node -e "require('express');require('multer');require('node:sqlite')" && python -B server/vad/worker.py </dev/null
CMD ["node","serve.mjs"]
