from fastapi import FastAPI
from pydantic import BaseModel
from typing import List, Dict, Optional
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
import json
import os

app = FastAPI(title="Nanogrid Central Hub")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

class HouseData(BaseModel):
    id: str
    P_G: float      # generation, W
    P_D: float      # demand, W
    P_avail: float  # battery power available for discharge, W
    C: float        # cost per W for this house's battery


class NanogridSystem(BaseModel):
    houses: List[HouseData]


class HouseResult(BaseModel):
    id: str
    P_surplus: float
    P_alloc: float
    P_recv: float = 0.0    # power RECEIVED by this house, W
    P_local_deficit: float
    P_supply: float = 0.0   # battery power drawn FROM this house, W
    P_stored: float = 0.0   # surplus energy stored in this house's battery, W


# ---- Core Algorithm 2 logic, reusable by both manual and hardware endpoints ----
def run_allocation(houses: List[HouseData]) -> List[HouseResult]:
    # Step 1: per-house surplus (Algorithm 2, lines 3-5)
    surplus = {}
    for h in houses:
        delta = h.P_G - h.P_D
        surplus[h.id] = max(0.0, delta)

    # Step 2: global totals (lines 6-7)
    P_G_total = sum(h.P_G for h in houses)
    P_D_total = sum(h.P_D for h in houses)
    delta_total = P_G_total - P_D_total
    total_surplus = sum(surplus.values())
    total_deficit = sum(max(0.0, h.P_D - h.P_G) for h in houses)

    results = []

    if delta_total >= 0:
        # Network sharing covers everything, no battery discharge needed.
        # Excess energy beyond all deficits is stored proportionally to surplus.
        excess = total_surplus - total_deficit
        for h in houses:
            if total_surplus > 0:
                p_stored = (surplus[h.id] / total_surplus) * excess
            else:
                p_stored = 0.0
            results.append(HouseResult(
                id=h.id,
                P_surplus=surplus[h.id],
                P_alloc=0.0,
                P_recv=max(0.0, h.P_D - h.P_G),
                P_local_deficit=0.0,
                P_supply=0.0,
                P_stored=p_stored
            ))
        return results

    # total_surplus < total_deficit: global deficit
    P_req = total_deficit - total_surplus
    P_available = sum(h.P_avail for h in houses)

    if P_available >= P_req:
        # Battery sufficient -> minimize cost, greedy by cheapest C first
        alloc = {h.id: 0.0 for h in houses}
        remaining = P_req
        for h in sorted(houses, key=lambda x: x.C):
            if remaining <= 0:
                break
            take = min(h.P_avail, remaining)
            alloc[h.id] = take
            remaining -= take
    else:
        # Battery insufficient -> every battery fully drawn
        alloc = {h.id: h.P_avail for h in houses}

    total_drawn = sum(alloc.values())
    supply = total_surplus + total_drawn

    for h in houses:
        deficit_i = max(0.0, h.P_D - h.P_G)
        if deficit_i > 0:
            p_recv = (deficit_i / total_deficit) * supply
        else:
            p_recv = 0.0
        results.append(HouseResult(
            id=h.id,
            P_surplus=surplus[h.id],
            P_alloc=alloc[h.id],
            P_recv=p_recv,
            P_local_deficit=deficit_i - p_recv,
            P_supply=alloc[h.id],
            P_stored=0.0
        ))
    return results


@app.get("/")
def home():
    dist = os.path.join(os.path.dirname(__file__), "..", "frontend", "dist", "index.html")
    if os.path.isfile(dist):
        return FileResponse(dist)
    return {"message": "Nanogrid Central Hub is running"}


# ---- Manual/testing endpoint (used by the frontend form) ----
@app.post("/nanogrids/allocate", response_model=List[HouseResult])
def allocate(system: NanogridSystem):
    return run_allocation(system.houses)


# ---- Hardware endpoints: each House Arduino pushes its own data, then polls its own result ----
house_data_store: Dict[str, HouseData] = {}
house_results_store: Dict[str, HouseResult] = {}

EXPECTED_HOUSE_IDS = {"H1", "H2", "H3", "H4"}

CONFIG_PATH = os.path.join(os.path.dirname(__file__), "house_config.json")
DEFAULT_LOADS = [{"name": f"Load {i+1}", "priority": 2} for i in range(5)]


def _default_config():
    return {hid: {"C": None, "loads": [dict(x) for x in DEFAULT_LOADS]} for hid in EXPECTED_HOUSE_IDS}


def load_house_config() -> Dict[str, dict]:
    if not os.path.exists(CONFIG_PATH):
        return _default_config()
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        base = _default_config()
        if isinstance(data, dict):
            for hid in EXPECTED_HOUSE_IDS:
                if isinstance(data.get(hid), dict):
                    base[hid].update({k: v for k, v in data[hid].items() if k in ("C", "loads")})
        return base
    except Exception:
        return _default_config()


def save_house_config(config: Dict[str, dict]) -> None:
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(config, f, indent=2)


house_config_store: Dict[str, dict] = load_house_config()


class LoadConfig(BaseModel):
    name: str
    priority: int


class HouseConfig(BaseModel):
    C: Optional[float] = None
    loads: Optional[List[LoadConfig]] = None


@app.post("/houses/{house_id}/data")
def submit_house_data(house_id: str, data: HouseData):
    house_data_store[house_id] = data

    # Once all 4 houses have reported in, recompute allocation for everyone
    if EXPECTED_HOUSE_IDS.issubset(house_data_store.keys()):
        houses = list(house_data_store.values())
        results = run_allocation(houses)
        for r in results:
            house_results_store[r.id] = r

    return {"message": f"Data received from {house_id}", "houses_reported": list(house_data_store.keys())}


@app.get("/houses/{house_id}/result", response_model=HouseResult)
def get_house_result(house_id: str):
    if house_id not in house_results_store:
        return {"id": house_id, "P_surplus": 0.0, "P_alloc": 0.0, "P_recv": 0.0, "P_local_deficit": 0.0, "P_supply": 0.0, "P_stored": 0.0}
    return house_results_store[house_id]


@app.get("/houses")
def get_all_house_data():
    return {
        "reported": list(house_data_store.keys()),
        "data": house_data_store,
        "results": house_results_store,
        "config": house_config_store,
    }


@app.get("/houses/{house_id}/config")
def get_house_config(house_id: str):
    if house_id not in EXPECTED_HOUSE_IDS:
        return {"error": "unknown house id"}
    return {"id": house_id, **house_config_store.get(house_id, {"C": None, "loads": DEFAULT_LOADS})}


@app.put("/houses/{house_id}/config")
def put_house_config(house_id: str, config: HouseConfig):
    if house_id not in EXPECTED_HOUSE_IDS:
        return {"error": "unknown house id"}
    current = house_config_store.get(house_id, {"C": None, "loads": [dict(x) for x in DEFAULT_LOADS]})
    if config.C is not None:
        current["C"] = float(config.C)
    if config.loads is not None:
        cleaned = []
        for item in config.loads[:5]:
            pr = int(item.priority)
            if pr < 1:
                pr = 1
            if pr > 3:
                pr = 3
            cleaned.append({"name": str(item.name)[:40], "priority": pr})
        # pad/trim to 5
        while len(cleaned) < 5:
            cleaned.append({"name": f"Load {len(cleaned)+1}", "priority": 2})
        current["loads"] = cleaned[:5]
    house_config_store[house_id] = current
    save_house_config(house_config_store)
    return {"id": house_id, **current}


# ---- Serve built phone app (frontend/dist) ----
DIST_DIR = os.path.join(os.path.dirname(__file__), "..", "frontend", "dist")
if os.path.isdir(DIST_DIR):
    app.mount("/assets", StaticFiles(directory=os.path.join(DIST_DIR, "assets")), name="assets")

    @app.get("/app")
    def serve_app():
        return FileResponse(os.path.join(DIST_DIR, "index.html"))

    @app.get("/manifest.webmanifest")
    def serve_manifest():
        return FileResponse(os.path.join(DIST_DIR, "manifest.webmanifest"), media_type="application/manifest+json")

    @app.get("/sw.js")
    def serve_sw():
        return FileResponse(os.path.join(DIST_DIR, "sw.js"), media_type="application/javascript")

    @app.get("/{full_path:path}")
    def spa_fallback(full_path: str):
        target = os.path.join(DIST_DIR, full_path)
        if full_path and os.path.isfile(target):
            return FileResponse(target)
        if full_path.startswith(("houses", "nanogrids")):
            return {"detail": "Not Found"}
        return FileResponse(os.path.join(DIST_DIR, "index.html"))