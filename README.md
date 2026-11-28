# SmartCart — Full-Stack MERN Storefront
### Course: 24CAI0303 / Back End Engineering (Sessions 25–48)
**Chitkara University**

SmartCart is a streamlined, readable, full-stack MERN (MongoDB, Express, React, Node.js) web application designed strictly around the syllabus requirements of **24CAI0303 / Back End Engineering**.

---

## 🚀 Quick Start Guide

### 1. Prerequisites
- **Node.js**: v18+ installed
- **MongoDB**: Running locally on `mongodb://127.0.0.1:27017` or use MongoDB Atlas.

### 2. Setup Environment Variables
The `server/.env` file is already configured for your local MongoDB:
```env
PORT=5001
MONGO_URI=mongodb://127.0.0.1:27017/smartcart
JWT_SECRET=smartcart_secret_key_2026
```
*(For MongoDB Atlas, replace `MONGO_URI` with your connection string: `mongodb+srv://<username>:<password>@cluster0.mongodb.net/smartcart?retryWrites=true&w=majority`)*

### 3. Seed Sample Data into MongoDB
Populates sample products, demo user, and demo order:
```bash
npm run seed
```
Demo Credentials:
- **Email**: `demo@smartcart.com`
- **Password**: `demo1234`

### 4. Run Locally
Open two terminal windows:

**Terminal 1 (Backend Server):**
```bash
npm run dev:server
# Server listens on http://localhost:5001
```

**Terminal 2 (Frontend Client):**
```bash
npm run dev:client
# Storefront opens at http://localhost:5173
```


## 📡 REST API Reference (For Postman Testing - Session 40)

### Auth Endpoints
- `POST /api/auth/register` — Register a new account (`{ name, email, password }`)
- `POST /api/auth/login` — Login user (`{ email, password }`) -> returns JWT token
- `GET /api/auth/me` — Get authenticated user profile *(Requires Header: `Authorization: Bearer <token>`)*

### Product CRUD Endpoints
- `GET /api/products` — Get all products (query params: `search`, `category`, `sort`)
- `GET /api/products/categories` — Get distinct category list
- `GET /api/products/:id` — Get single product details by ID
- `POST /api/products` — Create product *(Supports Multer multipart form file upload field `image`)*
- `PUT /api/products/:id` — Update product details by ID
- `DELETE /api/products/:id` — Delete product by ID

### Order Endpoints (Mongoose Populate)
- `POST /api/orders` — Create new order *(Requires JWT Auth)*
- `GET /api/orders/mine` — Get current user's orders with `.populate('user')` and `.populate('items.product')` *(Requires JWT Auth)*
- `GET /api/orders` — Get all system orders with populate

---

## 🗂️ Minimalist Project Structure

The codebase is organized with minimal files and zero bloat:

```
smartcart/
├── server/
│   ├── config/
│   │   └── db.js                 # MongoDB Mongoose connection
│   ├── middleware/
│   │   ├── auth.js               # JWT verification & protected routes
│   │   ├── errorHandler.js       # Centralized error handler
│   │   └── upload.js             # Multer image file upload configuration
│   ├── models/
│   │   ├── Order.js              # Order schema with User/Product refs (.populate)
│   │   ├── Product.js            # Product schema with validation & text index
│   │   └── User.js               # User schema with bcrypt hashing & validation
│   ├── routes/
│   │   ├── auth.js               # Register, login, me routes
│   │   ├── orders.js             # Order creation & populate routes
│   │   └── products.js           # Full CRUD product routes (GET, POST, PUT, DELETE)
│   ├── uploads/                  # Multer static uploaded images storage
│   ├── .env                      # MongoDB URI & JWT secret
│   ├── package.json              # Server dependencies & scripts
│   ├── seed.js                   # Seeder script for sample data
│   └── server.js                 # Unified Express application entry point
│
├── client/
│   ├── src/
│   │   ├── components/
│   │   │   ├── Navbar.jsx        # Navigation bar with Syllabus & Add Product links
│   │   │   ├── ProductCard.jsx   # Reusable product card with delete prop
│   │   │   ├── SyllabusModal.jsx # Interactive modal showcasing sessions 25-48 mapping
│   │   │   ├── Footer.jsx        # Footer with course info
│   │   │   └── ...
│   │   ├── context/
│   │   │   ├── AuthContext.jsx   # User authentication state
│   │   │   └── CartContext.jsx   # Shopping cart state with LocalStorage
│   │   ├── lib/
│   │   │   ├── api.js            # Fetch API wrapper with async/await & JWT handling
│   │   │   └── format.js         # Currency and image fallback formatting
│   │   ├── pages/
│   │   │   ├── Home.jsx          # Product catalog with search, category filter & delete
│   │   │   ├── AddProduct.jsx    # Multer image upload & controlled form handling
│   │   │   ├── ProductDetail.jsx # Product detail view
│   │   │   ├── Cart.jsx          # Shopping cart & checkout form
│   │   │   ├── Orders.jsx        # Order history with populated User & Product details
│   │   │   └── Login.jsx         # Controlled login form with demo account button
│   │   ├── App.jsx               # Single Page Application router
│   │   ├── main.jsx              # Application bootstrap
│   │   └── index.css             # Tailwind CSS styles & design tokens
│   ├── package.json              # Client dependencies
│   └── vite.config.js            # Vite configuration with /api & /uploads proxy
│
└── package.json                  # Root runner scripts (seed, dev:server, dev:client)
```
