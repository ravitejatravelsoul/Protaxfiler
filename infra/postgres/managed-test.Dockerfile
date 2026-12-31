FROM postgres:17-alpine
COPY infra/postgres/managed-test-entrypoint.sh /usr/local/bin/managed-test-entrypoint.sh
RUN apk add --no-cache openssl \
  && sed -i 's/\r$//' /usr/local/bin/managed-test-entrypoint.sh \
  && chmod +x /usr/local/bin/managed-test-entrypoint.sh
ENTRYPOINT ["/usr/local/bin/managed-test-entrypoint.sh"]
CMD ["postgres"]
