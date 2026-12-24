const fs = require('fs');

// Load PARKING_DATA
const content = fs.readFileSync('/tmp/parking-verify/admin/parking-data.js', 'utf8');
const dataMatch = content.match(/window\.PARKING_DATA\s*=\s*(\{.*\});?/s);
if (!dataMatch) {
  console.error("Failed to parse PARKING_DATA");
  process.exit(1);
}
const PARKING_DATA = JSON.parse(dataMatch[1]);
const units = Object.keys(PARKING_DATA);

console.log(`Total units available in database: ${units.length}`);

// Select 100 units to register/bind plate
const selected100 = units.slice(0, 100);

// Generate simulated storage object
const storage = {};
const mockPlates = [];

selected100.forEach((unit, idx) => {
  // Mock plate format ABC-1234 or 1234-XY
  const plate = `ABC-${String(idx + 1).padStart(4, '0')}`;
  mockPlates.push({ unit, plate });
  storage[unit] = {
    code: PARKING_DATA[unit].code,
    verified_at: new Date(Date.now() - Math.random()*86400000).toISOString(),
    plate: plate,
    bound_at: new Date(Date.now() - Math.random()*43200000).toISOString()
  };
});

console.log(`Successfully generated ${Object.keys(storage).length} verified & plate-bound user records.`);

// Run Lottery simulation matching admin-logic.js logic
const totalSpots = 486;
const FIXED_EXCLUDED_SPOTS = [335, 336, 337, 338, 339, 340, 341, 342, 33, 34, 35, 36, 37, 109];
const userExcluded = []; // test default or add custom

const allExcluded = [...new Set([...FIXED_EXCLUDED_SPOTS, ...userExcluded])].sort((a, b) => a - b);
const allSpots = Array.from({length: totalSpots}, (_, i) => i + 1);
const availableSpots = allSpots.filter(s => !allExcluded.includes(s));

console.log(`Total spots: ${totalSpots}`);
console.log(`Excluded spots (${allExcluded.length}): ${allExcluded.join(', ')}`);
console.log(`Available spots for lottery: ${availableSpots.length}`);

// Execute Fisher-Yates Shuffle
const shuffled = [...availableSpots];
for (let i = shuffled.length - 1; i > 0; i--) {
  const j = Math.floor(Math.random() * (i + 1));
  [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
}

// Assign spots
const verifiedUnits = Object.keys(storage);
const results = [];
const assignedSet = new Set();

verifiedUnits.forEach((unit, i) => {
  const spotNum = shuffled[i];
  const formattedSpot = String(spotNum).padStart(3, '0');
  assignedSet.add(spotNum);
  results.push({
    unit_no: unit,
    name: PARKING_DATA[unit].name,
    plate: storage[unit].plate,
    assigned_spot: formattedSpot
  });
});

// Verifications
console.log("\n--- VERIFICATION CHECKS ---");
console.log(`1. Total applicants: ${results.length} (Expected: 100) -> ${results.length === 100 ? 'PASS' : 'FAIL'}`);
console.log(`2. Unique assigned spots: ${assignedSet.size} (Expected: 100) -> ${assignedSet.size === 100 ? 'PASS' : 'FAIL'}`);

// Check if any excluded spot was assigned
const invalidAssigned = [...assignedSet].filter(s => allExcluded.includes(s));
console.log(`3. Any excluded spot assigned: ${invalidAssigned.length} -> ${invalidAssigned.length === 0 ? 'PASS' : 'FAIL (Found: ' + invalidAssigned.join(',') + ')'}`);

// Check spot bounds (1..486)
const outOfBounds = [...assignedSet].filter(s => s < 1 || s > 486);
console.log(`4. Out of bounds spots assigned: ${outOfBounds.length} -> ${outOfBounds.length === 0 ? 'PASS' : 'FAIL'}`);

console.log("\nFirst 10 Lottery Results Sample:");
console.table(results.slice(0, 10));

// Output browser injection snippet
const injectionScript = `
// Run this in browser console on admin page to load 100 test users:
(function() {
  const mockStorage = ${JSON.stringify(storage)};
  localStorage.setItem('parking_verified_units', JSON.stringify(mockStorage));
  console.log("100 mock verified records injected into localStorage!");
  alert("已成功寫入 100 筆測試登記與綁定資料！請重新整理頁面或點擊抽籤功能驗證。");
  location.reload();
})();
`;

fs.writeFileSync('/tmp/parking-verify/admin/inject_100_mock_users.js', injectionScript);
console.log("\nGenerated browser injection script at /tmp/parking-verify/admin/inject_100_mock_users.js");
