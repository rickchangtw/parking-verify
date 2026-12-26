from fastapi import APIRouter, Depends, HTTPException
import psycopg2
import json

router = APIRouter(prefix="/bind", tags=["bind"])

def get_db():
    conn = psycopg2.connect(host="10.43.51.133", dbname="parking", user="discourse")
    try:
        yield conn
    finally:
        conn.close()

@router.post("")
async def bind(unit_no: str, plate: str, db = Depends(get_db)):
    try:
        with db.cursor() as cur:
            cur.execute("SELECT status, assigned_spots, plate FROM parking.households WHERE unit_no = %s", (unit_no,))
            row = cur.fetchone()
            if not row:
                raise HTTPException(status_code=404, detail="查無此戶號")
            status, assigned_spots_blob, _ = row
            assigned_spots = json.loads(assigned_spots_blob) if assigned_spots_blob else []
            if not assigned_spots:
                raise HTTPException(status_code=403, detail="您未中籤本回合")
            cur.execute("UPDATE parking.households SET plate = %s WHERE unit_no = %s", (plate, unit_no))
            db.commit()
            return {"ok": True, "unit_no": unit_no, "plate": plate, "status": status}
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        raise HTTPException(status_code=500, detail=str(e))
