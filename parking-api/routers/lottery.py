from fastapi import APIRouter, Depends, HTTPException
import psycopg2
import json
from datetime import datetime

router = APIRouter(prefix="/lottery", tags=["lottery"])

def get_db():
    conn = psycopg2.connect(host="10.43.51.133", dbname="parking", user="discourse")
    try:
        yield conn
    finally:
        conn.close()

@router.post("")
async def lottery(rounds: int = 1, db = Depends(get_db)):
    try:
        with db.cursor() as cur:
            cur.execute("INSERT INTO parking.lottery_rounds (round_time, rounds) VALUES (NOW(), %s) RETURNING id", (rounds,))
            rid = cur.fetchone()[0]
            db.commit()
            return {"ok": True, "round_id": rid, "rounds": rounds, "message": "抽籤回合已記錄"}
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))
