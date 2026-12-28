"""Publish fake H1 MQTT data for local/phone testing (no hardware).
Run from repo root: python backend/fake_h1.py
"""
import json
import os
import time

import paho.mqtt.client as mqtt
from paho.mqtt.enums import CallbackAPIVersion

HOST = os.environ.get("MQTT_HOST", "127.0.0.1")
PORT = int(os.environ.get("MQTT_PORT", "1883"))

# Edit these values to simulate different H1 conditions.
H1 = {"P_G": 120.0, "P_D": 180.0, "P_avail": 30.0, "C": 0.5}

client = mqtt.Client(callback_api_version=CallbackAPIVersion.VERSION2, client_id="fake-h1")
client.connect(HOST, PORT, keepalive=60)
client.loop_start()
print(f"[fake-h1] publishing to nanogrid/house/H1/data via {HOST}:{PORT} (Ctrl+C to stop)")

seq = 0
try:
    while True:
        seq += 1
        payload = {"id": "H1", "seq": seq, **H1}
        client.publish("nanogrid/house/H1/data", json.dumps(payload), qos=1)
        print(f"[fake-h1] sent seq {seq}: {payload}")
        time.sleep(2)
except KeyboardInterrupt:
    pass
finally:
    client.loop_stop()
    client.disconnect()
