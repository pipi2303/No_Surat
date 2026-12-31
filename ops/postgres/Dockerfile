FROM postgres:16-alpine3.25@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93
# Use Alpine's privilege dropper instead of the bundled Go binary. Fail
# the build if the upstream entrypoint no longer has the expected call.
RUN apk upgrade --no-cache \
 && apk add --no-cache su-exec \
 && grep -Fq 'exec gosu postgres "$BASH_SOURCE" "$@"' /usr/local/bin/docker-entrypoint.sh \
 && sed -i 's/exec gosu postgres /exec su-exec postgres /' /usr/local/bin/docker-entrypoint.sh \
 && ! grep -q gosu /usr/local/bin/docker-entrypoint.sh \
 && rm /usr/local/bin/gosu \
 && test "$(su-exec postgres id -un)" = postgres
