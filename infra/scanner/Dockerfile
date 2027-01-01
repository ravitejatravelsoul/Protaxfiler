FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c

ARG CLAMAV_PACKAGE_VERSION=1.4.6+dfsg-0+deb12u1

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    "clamav=${CLAMAV_PACKAGE_VERSION}" \
    "clamav-daemon=${CLAMAV_PACKAGE_VERSION}" \
    "clamav-freshclam=${CLAMAV_PACKAGE_VERSION}" \
    "clamdscan=${CLAMAV_PACKAGE_VERSION}" \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /var/lib/clamav /run/clamav \
  && chown -R clamav:clamav /var/lib/clamav /run/clamav

COPY infra/scanner/clamd.conf /etc/clamav/clamd.conf
COPY infra/scanner/freshclam.conf /etc/clamav/freshclam.conf
COPY infra/scanner/entrypoint.sh /usr/local/bin/entrypoint

RUN sed -i 's/\r$//' /etc/clamav/clamd.conf /etc/clamav/freshclam.conf /usr/local/bin/entrypoint \
  && chmod 755 /usr/local/bin/entrypoint

USER clamav
EXPOSE 3310
HEALTHCHECK --interval=10s --timeout=10s --start-period=120s --retries=60 \
  CMD clamdscan --config-file=/etc/clamav/clamd.conf --ping=1
ENTRYPOINT ["/bin/sh", "/usr/local/bin/entrypoint"]
