# flowerd

flowerd turns a PostgreSQL schema into an interactive ERD explorer. See docs/superpowers/specs.

```
flowerd extract --url postgres://...      -o schema.json
flowerd extract --dump schema.sql         -o schema.json
flowerd build   --schema schema.json      -o dist/
flowerd serve   --url postgres://...                # live mode dev server
flowerd analyze --schema schema.json               # prints clusters, hubs, junctions, warnings
```
