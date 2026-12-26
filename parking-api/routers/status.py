from fastapi import APIRouter, Depends, HTTPException
import psycopg2
import json

router = APIRouter(prefix="/status", tags=["status"])

def get_db():
    conn = psycopg2.connect(host="10.43.51.133", dbname="parking", user="discourse")
    try:
        yield conn
    finally:
        conn.close()

@router.get("/{unit_no}")
async def status(unit_no: str, db = Depends(get_db)):
    try:
        with db.cursor() as cur:
            cur.execute("SELECT status, plate, assigned_spots FROM parking.households WHERE unit_no = %s", (unit_no,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="查無此戶號")
            st, plate, spots_blob = row
            spots = json.loads(spots_blob) if spots_blob else []
            return {"unit_no": unit_no, "status": st, "plate": plate, "assigned_spots": spots}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
