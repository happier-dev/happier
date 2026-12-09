FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
WORKDIR /fixture
RUN npm install --no-audit --no-fund --no-save esbuild@0.28.2
COPY browserChecks.js ./browserChecks.js
RUN ./node_modules/.bin/esbuild browserChecks.js --minify --sourcemap=external --outfile=public/browserChecks.min.js

FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
WORKDIR /fixture
ARG FIXTURE_APP_REVISION
RUN test -n "$FIXTURE_APP_REVISION"
ENV FIXTURE_APP_REVISION=$FIXTURE_APP_REVISION
LABEL org.opencontainers.image.revision=$FIXTURE_APP_REVISION
COPY server.mjs route.mjs index.html browser.js ./
COPY --from=build /fixture/public ./public
EXPOSE 3000
CMD ["node", "server.mjs"]
