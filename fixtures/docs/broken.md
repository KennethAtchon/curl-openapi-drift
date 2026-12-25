# Broken examples (synthetic)

```bash
curl -X PUT https://api.parcel.example/v1/shipments/shp_123
curl https://api.parcel.example/v1/shipment/shp_123
curl "https://api.parcel.example/v1/shipments?pageSize=20"
curl "https://api.parcel.example/v1/rates?from=LIS"
curl https://api.parcel.example/v1/rates -d from=LIS -d to=OPO
curl https://api.parcel.example/v2/shipments
curl https://api.parcel.example/v1/shipments/export
curl https://api.parcel.example/v1/shipments?status=late&page_size=20
```
