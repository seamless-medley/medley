# Stemia

Stem separation service for [Medley](https://github.com/seamless-medley/medley).

## Docker Images

The default image `stemia` needs an NVIDIA GPU and the NVIDIA Container Toolkit on the host.

The CPU-only image `stemia:cpu` runs without a GPU, but it is slower.

The commands below use the default image. For the CPU image, use `stemia:cpu` and drop `--gpus all`.

## Setup

The server runs in token mode by default, and you can switch to anonymous mode.

### Anonymous mode

Use this mode only on a trusted, private network,
because anyone who reaches the port can use the server.

```sh
docker run -d --gpus all -p 3002:3002 -e STEMIA_ALLOW_ANONYMOUS=1 stemia
```

Then point Medley at the server.
You can leave out the scheme and the port, so `stemia`, `stemia:3002` and `ws://stemia:3002` are the same endpoint.
Medley adds `ws://`, and port 3002 for `ws://`.
A `wss://` URL without a port uses the standard port 443.

```yaml
stemia:
  endpoint: stemia
```

### Token mode

1. Make a token. The server prints it once, so copy it now.

   ```sh
   docker run --rm -v stemia-data:/data stemia token add <name>
   ```

2. Run the server with the same volume.

   ```sh
   docker run -d --gpus all -p 3002:3002 -v stemia-data:/data stemia
   ```

3. Put the token in the Medley configuration.
   Stemia does not provide TLS, so it only speaks `ws://`.
   On a network that is not trusted, put a TLS proxy in front of it,
   such as [nginx](#tls-with-nginx), and use its `wss://` URL.

   ```yaml
   stemia:
     endpoint:
       url: wss://<host>
       token: stm_...
   ```

All token commands, run the same way as step 1:

```sh
# Make a token, it prints once
docker run --rm -v stemia-data:/data stemia token add <name>

# List the names of the tokens
docker run --rm -v stemia-data:/data stemia token list

# Revoke a token, it applies to the next connection
docker run --rm -v stemia-data:/data stemia token revoke <name>
```

### TLS with nginx

Publish the port on the loopback address only, so that clients can reach Stemia only through nginx.

```sh
docker run -d --gpus all -p 127.0.0.1:3002:3002 -v stemia-data:/data stemia
```

Then proxy to it from an nginx server block, and point Medley at `wss://stemia.example.com`.

```nginx
server {
    listen 443 ssl;
    server_name stemia.example.com;

    ssl_certificate     /etc/letsencrypt/live/stemia.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/stemia.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3002;

        # WebSocket upgrade
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        # nginx closes a quiet connection after 60 seconds by default
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
    }
}
```

## Environment variables

| Variable | Default | |
|---|---|---|
| `STEMIA_HOST` | `0.0.0.0` | Address to listen on |
| `STEMIA_PORT` | `3002` | Port to listen on |
| `STEMIA_TOKENS_FILE` | `/data/tokens.json` | Where the token hashes are kept |
| `STEMIA_ALLOW_ANONYMOUS` | off | `1` lets clients in without a token while no token exists. Use it on a trusted, private network only |
| `STEMIA_MAX_INPUT_MB` | `200` | The largest input a client may upload |
| `STEMIA_THREADS` | `2` on a GPU, torch's own default on a CPU | The CPU threads torch uses. On a GPU more threads only waste CPU, `0` restores the default of torch |

