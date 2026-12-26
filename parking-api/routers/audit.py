from fastapi import APIRouter, Depends
import psycopg2

router = APIRouter(prefix="/audit", tags=["audit"])

def get_db():
    conn = psycopg2.connect(host="10.43.51.133", dbname="parking", user="discourse")
    try:
        yield conn
    finally:
        conn.close()

@router.get("")
async def audit(limit: int = 50, db = Depends(get_db)):
    try:
        with db.cursor() as cur:
            cur.execute("SELECT unit_no, status, plate, assigned_spots, created_at FROM parking.households ORDER BY created_at DESC LIMIT %s", (limit,))
            rows = cur.fetchall()
            return {"audit": [{"unit_no": r[0], "status": r[1], "plate": r[2], "assigned_spots": json.loads(r[3]) if r[3] else [], "created_at": str(r[4])} for r in rows]}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
