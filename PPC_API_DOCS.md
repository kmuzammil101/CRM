# CRM Canvas — PPC Module API Documentation

**Base URL:** `http://localhost:8080/crm-backend`  
**Authentication:** All endpoints require `Authorization: Bearer <JWT_TOKEN>` unless marked public.  
**Response Format:** All responses are wrapped by `TransformInterceptor`:
```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": { ... }
}
```

---

## Roles & Access

| Role | Description |
|---|---|
| `Admin` | Full system access |
| `PPC` | Creates leads, views own leads, updates budgets usage, views ROI |
| `USER` (frontsell) | Views leads assigned to them, updates CRM statuses |

---

## 1. LEADS

### Lead Statuses

**System statuses** (set by Admin or PPC):

| Status | Description |
|---|---|
| `new` | Just submitted, not assigned |
| `assigned` | Assigned to a frontsell user |
| `overdue` | Marked as overdue |

**CRM statuses** (set by frontsell users only, on leads assigned to them):

`paid` · `schedule` · `noContact` · `contactLost` · `notInterested` · `invalid` · `contactInitiated` · `duplicate` · `inContact` · `strongFollowup` · `lost` · `onHold` · `unContacted` · `openForAll` · `connected` · `notConnected` · `refunded` · `unableToCater` · `informationOnly` · `emailOnly` · `statusUnknown` · `incorrectNoEmailOnly` · `languageBarrier` · `fakeLead`

### Lead Sources
`google` · `meta` · `website`

---

### POST /leads
**Create a new lead**

- **Roles:** Admin, PPC
- **Body:**
```json
{
  "fullName": "Ahmed Ali",
  "phone": "+923001234567",
  "email": "ahmed@example.com",
  "brandId": "664f1a2b3c4d5e6f7a8b9c0d",
  "source": "google",
  "serviceArea": "Karachi",
  "message": "Interested in SEO services",
  "followUpDate": "2026-05-30T00:00:00.000Z"
}
```
- **Notes:**
  - `serviceArea`, `message`, `followUpDate` are optional
  - Status defaults to `new`, `assignedTo` defaults to `null`
  - `createdBy` is auto-set from JWT

---

### GET /leads
**List leads with filters and tab counts**

- **Roles:** Admin (all leads), PPC (own leads), USER/frontsell (assigned leads)
- **Query Params:**

| Param | Type | Description |
|---|---|---|
| `tab` | `submitted\|unassigned\|assigned\|overdue` | Tab filter (mutually exclusive with `status`) |
| `source` | `google\|meta\|website` | Filter by lead source |
| `status` | LeadStatus enum | Filter by specific status |
| `brandId` | MongoId | Filter by brand |
| `search` | string | Search fullName, email, phone |
| `page` | number | Default: 1 |
| `limit` | number | Default: 10 |

- **Tab Logic:**

| Tab | Filter Applied |
|---|---|
| `submitted` | All leads |
| `unassigned` | `assignedTo: null` |
| `assigned` | `assignedTo: not null` |
| `overdue` | `status: "overdue"` |

- **Response includes `tabCounts`** in every response (one aggregation, zero extra cost):
```json
{
  "data": [...],
  "totalDocuments": 21,
  "totalPages": 3,
  "previousPage": null,
  "nextPage": 2,
  "tabCounts": {
    "submitted": 21,
    "unassigned": 6,
    "assigned": 15,
    "overdue": 9
  }
}
```

---

### GET /leads/stats/today
**Today's sidebar stats**

- **Roles:** Admin, PPC
- **Notes:** PPC only sees stats for their own leads
- **Response:**
```json
{
  "todayCount": 3,
  "yesterdayCount": 1,
  "bySource": {
    "google": 11,
    "meta": 7,
    "website": 3
  }
}
```

---

### GET /leads/assignable-users
**Get frontsell users for the assign dropdown**

- **Roles:** Admin, PPC
- **Response:**
```json
[
  { "_id": "...", "name": "John Doe", "email": "john@example.com", "job": "frontsell" }
]
```

---

### GET /leads/:id
**Get a single lead**

- **Roles:** Admin, PPC (own leads only), USER/frontsell (assigned leads only)
- **Response:** Full lead document with populated `brandId`, `createdBy`, `assignedTo`

---

### PATCH /leads/:id
**Update lead details**

- **Roles:** Admin, PPC (own leads only)
- **Body:** Any field from CreateLeadDto (all optional)
```json
{
  "fullName": "Ahmed Ali Updated",
  "phone": "+923009999999",
  "serviceArea": "Lahore",
  "followUpDate": "2026-06-01T00:00:00.000Z"
}
```

---

### PATCH /leads/:id/status
**Update lead status**

- **Roles:**
  - Admin → can set any status
  - PPC → can set system statuses (`new`, `assigned`, `overdue`) on own leads
  - USER/frontsell → can set CRM statuses only on leads assigned to them
- **Body:**
```json
{
  "status": "inContact",
  "followUpDate": "2026-05-30T00:00:00.000Z"
}
```

---

### PATCH /leads/:id/assign
**Assign a single lead to a frontsell user**

- **Roles:** Admin only
- **Notes:** `assignedTo` must be a user with `job: "frontsell"`. Automatically sets `status → assigned`.
- **Body:**
```json
{
  "assignedTo": "664f1a2b3c4d5e6f7a8b9c0e"
}
```

---

### POST /leads/bulk-assign
**Bulk assign multiple leads to a frontsell user**

- **Roles:** Admin only
- **Notes:** All `leadIds` get `status → assigned` and `assignedTo → userId` in a single `updateMany`. Validates the target is a frontsell user.
- **Body:**
```json
{
  "leadIds": [
    "664f1a2b3c4d5e6f7a8b9c01",
    "664f1a2b3c4d5e6f7a8b9c02",
    "664f1a2b3c4d5e6f7a8b9c03"
  ],
  "assignedTo": "664f1a2b3c4d5e6f7a8b9c0e"
}
```
- **Response:**
```json
{ "modifiedCount": 3 }
```

---

### DELETE /leads/:id
**Soft delete a lead**

- **Roles:** Admin only
- **Notes:** Sets `isDeleted: true`, `deletedAt: now`. Record is never returned in any query after deletion.

---

## 2. BUDGETS

### POST /budgets
**Admin creates a budget allocation for a brand+month**

- **Roles:** Admin only
- **Notes:** One allocation per brand per month enforced at DB level (unique index). Returns `409 Conflict` if duplicate.
- **Body:**
```json
{
  "brandId": "664f1a2b3c4d5e6f7a8b9c0d",
  "month": "2026-05",
  "assignedAmount": 18000,
  "notes": "Q2 Google Ads budget"
}
```

---

### GET /budgets/overview
**KPI totals + chart data grouped by month**

- **Roles:** Admin, PPC
- **Query Params:**

| Param | Type | Description |
|---|---|---|
| `brandId` | MongoId | Filter to a specific brand |
| `year` | `YYYY` | Filter all months within a year |

- **Response:**
```json
{
  "totalAssigned": 124000,
  "totalUsed": 90000,
  "totalRemaining": 34000,
  "chartData": [
    {
      "month": "2026-03",
      "brands": [
        {
          "brandId": "...",
          "brandName": "Acme Corp",
          "assigned": 12000,
          "used": 11800,
          "remaining": 200
        }
      ]
    },
    { "month": "2026-04", "brands": [...] }
  ]
}
```
- **Notes:** Single `$facet` aggregation — one MongoDB round trip.

---

### GET /budgets
**Paginated list of budget cards**

- **Roles:** Admin, PPC
- **Query Params:**

| Param | Type | Description |
|---|---|---|
| `brandId` | MongoId | Filter by brand |
| `month` | `YYYY-MM` | Specific month |
| `year` | `YYYY` | All months in year |
| `page` | number | Default: 1 |
| `limit` | number | Default: 10 |

- **Each record includes computed fields** (not stored in DB):
```json
{
  "brandId": { "brandName": "Acme Corp", "currency": "USD", "country": "US" },
  "month": "2026-03",
  "assignedAmount": 12000,
  "usedAmount": 11800,
  "remaining": 200,
  "usagePercent": 98,
  "assignedBy": { "name": "Super Admin", "email": "admin@canvas.com" }
}
```

---

### GET /budgets/:id
**Get a single budget allocation**

- **Roles:** Admin, PPC
- **Response:** Same shape as list item above (with `remaining` + `usagePercent` computed)

---

### PATCH /budgets/:id
**Admin updates assigned amount or notes**

- **Roles:** Admin only
- **Validation:** `assignedAmount` cannot be set below current `usedAmount`
- **Body:**
```json
{
  "assignedAmount": 20000,
  "notes": "Increased for campaign expansion"
}
```

---

### PATCH /budgets/:id/usage
**PPC updates how much budget was used**

- **Roles:** Admin, PPC
- **Validation:** `usedAmount` cannot exceed `assignedAmount`
- **Body:**
```json
{ "usedAmount": 13500 }
```
- **Response:** Full record with recomputed `remaining` and `usagePercent`

---

### DELETE /budgets/:id
**Soft delete a budget allocation**

- **Roles:** Admin only

---

## 3. BRAND & ROI

### GET /brand-roi/overview
**Conversion rates and ROI per brand**

- **Roles:** Admin, PPC
- **Query Params:**

| Param | Type | Description |
|---|---|---|
| `brandId` | MongoId | Filter to a specific brand |
| `month` | `YYYY-MM` | Filter by specific month (takes precedence over `year`) |
| `year` | `YYYY` | Filter all months within a year |

- **Conversion Logic:**
  - Converted = invoices with `status: paid OR partially_paid` created by **frontsell users** for that brand
  - Total Return = sum of `amountPaid` on those invoices
  - Conv Rate = `(converted / totalLeads) × 100`
  - ROI = `((totalReturn − budgetUsed) / budgetUsed) × 100`
  - Budget % = `(budgetUsed / budgetAssigned) × 100`

- **Response:**
```json
{
  "totalLeads": 21,
  "converted": 4,
  "budgetUsed": 90000,
  "totalReturn": 8000,
  "brandsShown": 3,
  "brands": [
    {
      "brandId": "...",
      "brandName": "Acme Corp",
      "brandLogo": "uploads/abc123.jpg",
      "totalLeads": 8,
      "converted": 2,
      "convRate": 25,
      "totalReturn": 4000,
      "budgetUsed": 29400,
      "budgetAssigned": 40000,
      "budgetPercent": 74,
      "roi": -86
    }
  ],
  "chartData": [
    { "brandName": "Acme Corp",        "budgetUsed": 29400, "totalReturn": 4000 },
    { "brandName": "Stark Industries", "budgetUsed": 44700, "totalReturn": 2000 },
    { "brandName": "Wayne Enterprises","budgetUsed": 15900, "totalReturn": 2000 }
  ]
}
```

- **Performance:** 5 DB calls total (brands, frontsell user IDs, leads aggregate, invoices aggregate, budgets aggregate) — all aggregations run in parallel conceptually and are non-blocking.

---

## 4. UPDATED EXISTING ENDPOINTS

### Brands (updated access)

| Endpoint | Change |
|---|---|
| `GET /brands` | PPC role added to allowed roles |
| `GET /brands/:id` | PPC role added to allowed roles |

PPC users need brand list access to populate dropdowns in Add Lead and Budget View.

---

## Access Control Matrix

| Endpoint | Admin | PPC | USER (frontsell) |
|---|---|---|---|
| `POST /leads` | ✅ | ✅ | ❌ |
| `GET /leads` | ✅ all | ✅ own | ✅ assigned |
| `GET /leads/stats/today` | ✅ | ✅ own | ❌ |
| `GET /leads/assignable-users` | ✅ | ✅ | ❌ |
| `GET /leads/:id` | ✅ | ✅ own | ✅ assigned |
| `PATCH /leads/:id` | ✅ | ✅ own | ❌ |
| `PATCH /leads/:id/status` | ✅ any | ✅ system statuses, own | ✅ CRM statuses, assigned |
| `PATCH /leads/:id/assign` | ✅ | ❌ | ❌ |
| `POST /leads/bulk-assign` | ✅ | ❌ | ❌ |
| `DELETE /leads/:id` | ✅ | ❌ | ❌ |
| `POST /budgets` | ✅ | ❌ | ❌ |
| `GET /budgets/overview` | ✅ | ✅ | ❌ |
| `GET /budgets` | ✅ | ✅ | ❌ |
| `GET /budgets/:id` | ✅ | ✅ | ❌ |
| `PATCH /budgets/:id` | ✅ | ❌ | ❌ |
| `PATCH /budgets/:id/usage` | ✅ | ✅ | ❌ |
| `DELETE /budgets/:id` | ✅ | ❌ | ❌ |
| `GET /brand-roi/overview` | ✅ | ✅ | ❌ |
| `GET /brands` | ✅ | ✅ | ✅ |
| `GET /brands/:id` | ✅ | ✅ | ✅ |

---

## Schema Reference

### Lead
```
_id, fullName, phone, email, brandId (Brand), source (enum),
serviceArea?, message?, status (enum), assignedTo (User)?,
createdBy (User), followUpDate?, isDeleted, deletedAt, createdAt, updatedAt
```
**DB Indexes:** `(createdBy, status)`, `(brandId, source)`, `createdAt desc`

### Budget
```
_id, brandId (Brand), month (YYYY-MM), assignedAmount, usedAmount,
assignedBy (User), notes?, isDeleted, deletedAt, createdAt, updatedAt
```
**DB Indexes:** `(brandId, month)` unique, `month desc`

---

## Error Responses

| Code | Scenario |
|---|---|
| `400 Bad Request` | Validation failed, usedAmount > assignedAmount, no leads selected for bulk assign |
| `401 Unauthorized` | Missing or invalid JWT |
| `403 Forbidden` | Role not permitted, or accessing another user's resource |
| `404 Not Found` | Resource does not exist or is soft-deleted |
| `409 Conflict` | Duplicate budget allocation for same brand+month |

---

*Generated: 2026-05-21 | CRM Canvas Backend v1*
