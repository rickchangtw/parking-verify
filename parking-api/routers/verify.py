from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
import psycopg2
from pgcrypto import pgp_sym_decrypt

router = APIRouter(prefix="/verify", tags=["verify"])

PG_KEY = "migration-key-2026-dec"

def get_db():
    conn = psycopg2.connect(host="10.43.51.133", dbname="parking", user="discourse")
    try:
        yield conn
    finally:
        conn.close()

class VerifyIn(BaseModel):
    unit_no: str
    code: str

@router.post("")
async def verify(inp: VerifyIn, db = Depends(get_db)):
    try:
        with db.cursor() as cur:
            cur.execute("SELECT verification_code_encrypted FROM parking.households WHERE unit_no = %s", (inp.unit_no,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="查無此戶號")
            ok = pgp_sym_decrypt(row[0], PG_KEY) == inp.code.encode()
            return {"ok": ok, "unit_no": inp.unit_no, "error": "驗證碼錯誤" if not ok else None}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
