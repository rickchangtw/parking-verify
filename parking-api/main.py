from fastapi import FastAPI, Depends, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import psycopg2
import os

app = FastAPI(title="parking-api", version="1.0.0")

# CORS：僅允許 GitHub Pages
app.add_middleware(
    CORSMiddleware,
    allow_origins=["https://rickchangtw.github.io"],
    allow_credentials=True,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "Authorization"],
)

# DB 連線工廠（簡單版，實務上應用連線池）
PG_KEY = os.getenv("PARKING_ENC_KEY", "migration-key-2026-dec")

def get_db():
    conn = psycopg2.connect(
        host="10.43.51.133",
        dbname="parking",
        user="discourse",
    )
    try:
        yield conn
    finally:
        conn.close()

# Pydantic 模型
class VerifyIn(BaseModel):
    unit_no: str
    code: str

class BindIn(BaseModel):
    unit_no: str
    plate: str

class StatusOut(BaseModel):
    unit_no: str
    status: str
    plate: str | None
    assigned_spots: list

# --- 端點 ---

@app.get("/health", tags=["health"])
async def health():
    return {"ok": True}

@app.post("/verify", tags=["verify"], status_code=status.HTTP_200_OK)
async def verify(inp: VerifyIn, db = Depends(get_db)):
    try:
        with db.cursor() as cur:
            # SQL 端以 pgcrypto 解密（extension 已裝於 parking 庫），不明碼出 DB
            cur.execute(
                "SELECT pgp_sym_decrypt(verification_code_encrypted, %s) FROM parking.households WHERE unit_no = %s",
                (PG_KEY, inp.unit_no)
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="查無此戶號")
            # 比對（constant-time 比對避免時序側信道）
            # 前導 0 寬容（2026-12-26 核決）：5 位輸入補前導 0 再比一次（全庫碼皆 6 位，唯一對應）
            import hmac
            given = inp.code
            ok = hmac.compare_digest(row[0], given) or (
                len(given) == 5 and hmac.compare_digest(row[0], "0" + given)
            )
            if ok:
                # 核決 #1（2026-12-27）：驗證成功即登記——回寫 DB（冪等；僅 pending 昇 verified，不覆寫中籤/綁定態）
                cur.execute(
                    "UPDATE parking.households SET status='verified', updated_at=NOW() "
                    "WHERE unit_no=%s AND status='pending'",
                    (inp.unit_no,)
                )
                db.commit()
                return {"ok": True, "unit_no": inp.unit_no}
            else:
                return {"ok": False, "error": "驗證碼錯誤"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/bind", tags=["bind"], status_code=status.HTTP_200_OK)
async def bind(inp: BindIn, db = Depends(get_db)):
    try:
        with db.cursor() as cur:
            # 檢查戶號是否存在
            cur.execute("SELECT status, assigned_spots, plate FROM parking.households WHERE unit_no = %s", (inp.unit_no,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="查無此戶號")
            status, assigned_spots_blob, existing_plate = row
            # 僅中籤戶可綁（assigned_spots 非空）
            import json
            assigned_spots = json.loads(assigned_spots_blob) if assigned_spots_blob else []
            if not assigned_spots:
                raise HTTPException(status_code=403, detail="您未中籤本回合")
            # 若已有車牌則視為重綁或更新
            cur.execute(
                "UPDATE parking.households SET plate = %s WHERE unit_no = %s",
                (inp.plate, inp.unit_no)
            )
            db.commit()
            return {"ok": True, "unit_no": inp.unit_no, "plate": inp.plate, "status": status}
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/lottery", tags=["lottery"], status_code=status.HTTP_200_OK)
async def lottery(rounds: int = 1, db = Depends(get_db)):
    # 簡化版：只標記一個抽籤回合，實際抽籤規則在 admin-logic.js
    import json, datetime
    with db.cursor() as cur:
        cur.execute(
            "INSERT INTO parking.lottery_rounds (round_time, rounds) VALUES (NOW(), %s) RETURNING id",
            (rounds,)
        )
        rid = cur.fetchone()[0]
        db.commit()
        return {"ok": True, "round_id": rid, "rounds": rounds, "message": "抽籤回合已記錄，實際抽籤規則請參考 admin 後台"}
    
@app.get("/stats", tags=["verify"])
async def stats(db = Depends(get_db)):
    # 核決 #1（2026-12-27）：全體登記統計（跨裝置唯一真相；前端「已登記 N/總數」以此為準）
    try:
        with db.cursor() as cur:
            cur.execute("SELECT count(*) FROM parking.households")
            total = cur.fetchone()[0]
            cur.execute("SELECT count(*) FROM parking.households WHERE status='verified'")
            registered = cur.fetchone()[0]
        return {"registered": registered, "total": total}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/status/{unit_no}", tags=["status"], response_model=StatusOut)
async def status(unit_no: str, db = Depends(get_db)):
    try:
        with db.cursor() as cur:
            cur.execute(
                "SELECT status, plate, assigned_spots FROM parking.households WHERE unit_no = %s",
                (unit_no,)
            )
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="查無此戶號")
            st, plate, spots_blob = row
            import json
            spots = json.loads(spots_blob) if spots_blob else []
            return {"unit_no": unit_no, "status": st, "plate": plate, "assigned_spots": spots}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
