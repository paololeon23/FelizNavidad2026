"""POST entregas → Apps Script.
GAS responde 302 a /macros/echo: el POST ya se guardó; el echo se lee con GET.
"""
import json
import time
import uuid
import requests

URL = "https://script.google.com/macros/s/AKfycbzwT5d6unm4otOBPnVGQgiYb4VcN3k_ZXg_DuNIGegs8HOW-pojsGyur8U9BB3HxbHR/exec"

TRABAJADORES = [
    {"dni": "70839380", "nombre": "LEON ANTUNEZ PAOLO CRISTOPHER", "area": "Cosecha", "fundo": "Licapa II", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Luciana", "edad": 8, "rango": "6-10"}, {"nombre": "Mateo", "edad": 5, "rango": "3-5"}, {"nombre": "Sofia", "edad": 12, "rango": "11-14"}], "hora": "08:12"},
    {"dni": "45678912", "nombre": "QUISPE HUAMAN MARIA ELENA", "area": "Packing", "fundo": "Santa Maria", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Valentina", "edad": 4, "rango": "3-5"}, {"nombre": "Diego", "edad": 9, "rango": "6-10"}], "hora": "08:18"},
    {"dni": "12345678", "nombre": "ROJAS SILVA JORGE LUIS", "area": "Riego", "fundo": "Licapa I", "canasta": True, "juguetes": False, "hijos": [], "hora": "08:25"},
    {"dni": "87654321", "nombre": "CONDORI PAREDES ANA LUCIA", "area": "Calidad", "fundo": "Villacuri", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Thiago", "edad": 2, "rango": "0-2"}], "hora": "08:31"},
    {"dni": "70451233", "nombre": "MAMANI FLORES CARLOS ALBERTO", "area": "Cosecha", "fundo": "Licapa III", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Camila", "edad": 7, "rango": "6-10"}, {"nombre": "Bruno", "edad": 11, "rango": "11-14"}], "hora": "08:40"},
    {"dni": "70199844", "nombre": "CHAVEZ RIVERA ROSA MARIA", "area": "Packing", "fundo": "Licapa II", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Emily", "edad": 3, "rango": "3-5"}], "hora": "08:47"},
    {"dni": "70922156", "nombre": "TORRES CALDERON PEDRO JOSE", "area": "Riego", "fundo": "Licapa IV", "canasta": True, "juguetes": False, "hijos": [], "hora": "08:55"},
    {"dni": "70566789", "nombre": "SALAZAR MENDOZA JULIA BEATRIZ", "area": "Cosecha", "fundo": "Licapa I", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Adrian", "edad": 6, "rango": "6-10"}, {"nombre": "Mia", "edad": 1, "rango": "0-2"}], "hora": "09:03"},
    {"dni": "70233411", "nombre": "HUARCAYA LOPEZ MIGUEL ANGEL", "area": "Calidad", "fundo": "Santa Maria", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Nicolas", "edad": 14, "rango": "11-14"}], "hora": "09:11"},
    {"dni": "70881122", "nombre": "PACHECO GUTIERREZ LUZ MARINA", "area": "Packing", "fundo": "Villacuri", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Allison", "edad": 9, "rango": "6-10"}, {"nombre": "Sebas", "edad": 5, "rango": "3-5"}, {"nombre": "Kiara", "edad": 16, "rango": "15-18"}], "hora": "09:20"},
    {"dni": "70344567", "nombre": "VARGAS ALARCON FERNANDO", "area": "Cosecha", "fundo": "Licapa II", "canasta": True, "juguetes": False, "hijos": [], "hora": "09:28"},
    {"dni": "70677890", "nombre": "YUPANQUI CASTRO GLORIA ESTHER", "area": "Riego", "fundo": "Licapa III", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Gael", "edad": 4, "rango": "3-5"}], "hora": "09:36"},
    {"dni": "70418902", "nombre": "RAMIREZ SOTO JOSE ANTONIO", "area": "Calidad", "fundo": "Licapa I", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Renata", "edad": 10, "rango": "6-10"}, {"nombre": "Ian", "edad": 13, "rango": "11-14"}], "hora": "09:44"},
    {"dni": "70990031", "nombre": "CUEVA PALOMINO SANDRA PATRICIA", "area": "Packing", "fundo": "Licapa IV", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Liam", "edad": 2, "rango": "0-2"}], "hora": "09:52"},
    {"dni": "70112245", "nombre": "AGUILAR RONDON VICTOR HUGO", "area": "Cosecha", "fundo": "Santa Maria", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Aitana", "edad": 8, "rango": "6-10"}, {"nombre": "Dylan", "edad": 15, "rango": "15-18"}], "hora": "10:05"},
    {"dni": "70755618", "nombre": "ESPINOZA TITO CARMEN ROSA", "area": "Cosecha", "fundo": "Licapa II", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Zoe", "edad": 6, "rango": "6-10"}], "hora": "10:14"},
    {"dni": "70288741", "nombre": "MEJIA CARDENAS LUIS ENRIQUE", "area": "Packing", "fundo": "Licapa I", "canasta": True, "juguetes": True, "hijos": [{"nombre": "Ariana", "edad": 7, "rango": "6-10"}], "hora": "10:22"},
    {"dni": "70501998", "nombre": "PONCE DELGADO MARIA FERNANDA", "area": "Calidad", "fundo": "Licapa III", "canasta": True, "juguetes": False, "hijos": [], "hora": "10:30"},
]


def post_one(t, fecha="2026-12-17"):
    body = {
        "clientId": str(uuid.uuid4()),
        "type": "entrega",
        "payload": {
            "dni": t["dni"],
            "nombre": t["nombre"],
            "area": t["area"],
            "fundo": t["fundo"],
            "canasta": t["canasta"],
            "juguetes": t["juguetes"],
            "regalos": t["juguetes"],
            "hijos": t["hijos"],
            "fecha_local": fecha,
            "hora_escaneada": t["hora"],
            "hora_local": t["hora"],
        },
    }
    raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
    headers = {"Content-Type": "text/plain;charset=utf-8"}

    session = requests.Session()
    # 1) POST al /exec (aquí se guarda)
    r = session.post(URL, data=raw, headers=headers, allow_redirects=False, timeout=90)
    # 2) Leer respuesta en el echo con GET
    if r.status_code in (301, 302, 303, 307, 308) and r.headers.get("Location"):
        r2 = session.get(r.headers["Location"], timeout=90)
        r2.raise_for_status()
        return r2.json()
    r.raise_for_status()
    return r.json()


def existing_dnis():
    r = requests.get(URL, timeout=60)
    r.raise_for_status()
    data = r.json()
    return {e["dni"] for e in data.get("entregas") or []}, int(data.get("total") or 0)


def main():
    have, total = existing_dnis()
    print(f"Ya en Sheets: {total}", flush=True)
    pending = [t for t in TRABAJADORES if t["dni"] not in have]
    print(f"Por enviar: {len(pending)}", flush=True)
    ok = 0
    for i, t in enumerate(pending, 1):
        try:
            res = post_one(t)
            saved = bool(res.get("ok") and res.get("saved") and not res.get("ya_entregado"))
            if saved:
                ok += 1
            print(f"{i:02d}. {t['dni']} {'OK' if saved else 'DUP/ERR'} {res}", flush=True)
        except Exception as e:
            print(f"{i:02d}. {t['dni']} ERROR {e}", flush=True)
        time.sleep(0.6)
    _, total2 = existing_dnis()
    print(f"\nNuevas: {ok} · Total ahora: {total2}", flush=True)


if __name__ == "__main__":
    main()
