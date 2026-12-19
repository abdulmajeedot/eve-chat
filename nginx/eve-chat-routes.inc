# The four servers behind one address, for both the http and the https server in eve-chat.conf.

# imported workbooks, documents and PDFs go up to 60 MB (server/api.ts)
client_max_body_size 64m;

proxy_http_version 1.1;
proxy_set_header Host $http_host;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection $connection_upgrade;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
# live changes (server-sent events), chat replies as they stream, and Vite's reload socket
proxy_buffering off;
proxy_request_buffering off;
proxy_cache off;
proxy_read_timeout 1h;
proxy_send_timeout 1h;

# without the slash the app's base doesn't match
location = /workbook  { return 301 /workbook/$is_args$args; }
location = /documents { return 301 /documents/$is_args$args; }
location = /drawings  { return 301 /drawings/$is_args$args; }

location /workbook/  { proxy_pass http://eve_workbook; }
location /documents/ { proxy_pass http://eve_documents; }
location /drawings/  { proxy_pass http://eve_drawings; }
location /           { proxy_pass http://eve_web; }
