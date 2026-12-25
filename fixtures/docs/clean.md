# Clean examples (synthetic)

```bash
curl "https://api.parcel.example/v1/shipments?status=late&page_size=20&api_key=$KEY"
curl -sS -G https://api.parcel.example/v1/rates \
  -d from=LIS --data-urlencode "to=New York" | jq .
curl 'https://api.parcel.example/v1/shipments?created[after]=2026-01-01'
```

```console
$ curl -X DELETE https://api.parcel.example/v1/shipments/shp_123 -H "Authorization: Bearer $TOKEN"
```

```sh
curl https://api.parcel.example/v1/shipments -H 'Content-Type: application/json' -d @- <<JSON
{ "note": "curl https://example.com/this-is-data-not-a-command" }
JSON
curl "$BASE_URL/shipments/<shipment id>"
```

```json
{ "text": "curl https://api.parcel.example/v1/not-a-shell-block" }
```
