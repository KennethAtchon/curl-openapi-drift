# Examples this tool must not call valid (synthetic)

```bash
curl "https://api.parcel.example/v1/shipments?$FILTERS"
curl https://other.example/v1/shipments
curl "https://api.parcel.example/v1/search?city=Porto"
curl -X "$METHOD" https://api.parcel.example/v1/shipments
curl "https://api.parcel.example/v1/$RESOURCE"
curl https://api.parcel.example/v1/depots/status
curl --made-up-flag x https://api.parcel.example/v1/shipments
curl "https://api.parcel.example/v1/shipments/shp_[1-3]"
curl -I https://api.parcel.example/v1/shipments
echo shp_1 | xargs -I{} curl https://api.parcel.example/v1/shipments/{}
ID=$(curl https://api.parcel.example/v1/shipments)
```
