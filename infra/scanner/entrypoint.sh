set -eu

freshclam --config-file=/etc/clamav/freshclam.conf --stdout
freshclam --config-file=/etc/clamav/freshclam.conf --daemon --stdout
exec clamd --config-file=/etc/clamav/clamd.conf --foreground=true
