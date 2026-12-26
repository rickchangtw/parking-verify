from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
import psycopg2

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
            cur.execute("SELECT pgp_sym_decrypt(verification_code_encrypted, %s) FROM parking.households WHERE unit_no = %s", (PG_KEY, inp.unit_no))
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="查無此戶號")
            import hmac
            # 前導 0 寬容（2026-12-26 核決）：5 位輸入補前導 0 再比一次（全庫碼皆 6 位，唯一對應）
            given = inp.code
            ok = hmac.compare_digest(row[0], given) or (
                len(given) == 5 and hmac.compare_digest(row[0], "0" + given)
            )
            return {"ok": ok, "unit_no": inp.unit_no, "error": "驗證碼錯誤" if not ok else None}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
