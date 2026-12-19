FROM node:22-bookworm-slim AS api
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY server.js .
USER node
EXPOSE 3000
CMD ["node", "server.js"]

FROM python:3.14-slim-bookworm AS ml
WORKDIR /app
COPY --from=api /usr/local/bin/node /usr/local/bin/node
COPY ml/requirements.txt ml/
RUN pip install --no-cache-dir -r ml/requirements.txt
COPY ml/*.py ml/
COPY scripts/synthetic.js scripts/
COPY src/services/analytics.js src/services/
ENV PYTHONDONTWRITEBYTECODE=1
RUN python ml/train.py && python ml/spending.py && python ml/lab.py && python -m unittest discover -s ml
USER 10001
EXPOSE 8765
CMD ["python", "-m", "uvicorn", "api:app", "--app-dir", "ml", "--host", "0.0.0.0", "--port", "8765"]
