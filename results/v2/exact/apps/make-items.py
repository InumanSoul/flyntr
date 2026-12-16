# Writes items.json for the Exact apps from fixtures/scale/<n>/menu.json.
# Price is preformatted exactly as pedilac formats PYG ("Gs. 8.000").
import json, sys
n = sys.argv[1]
m = json.load(open(f"fixtures/scale/{n}/menu.json"))
json.dump([{"id": p["id"], "name": p["name"], "price": "Gs. " + f"{p['price']:,}".replace(",", ".")} for p in m["products"]], sys.stdout, ensure_ascii=False)
