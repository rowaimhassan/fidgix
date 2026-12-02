# Fidgix - Kids toy store (Node.js)

Storefront + admin panel. Saved in MongoDB Atlas when MONGODB_URI is set, otherwise in `data/products.json` (fine on your own computer).

## Run on your computer
1. Install Node.js 18+ from https://nodejs.org
2. In this folder run:
   - Mac/Linux:  `npm install` then `ADMIN_PASSWORD=yourpassword npm start`
   - Windows (cmd): `npm install`, then `set ADMIN_PASSWORD=yourpassword`, then `npm start` (3 separate lines)
3. Store: http://localhost:3000    Admin: http://localhost:3000/admin.html

If you don't set ADMIN_PASSWORD the default is `fidgix123`. Change it before going live!

## First things to do in Admin
- Save your real WhatsApp number (e.g. 923001234567)
- Edit/delete the sample products and add your own, with photos

## Put it online FREE with permanent data (Render + MongoDB Atlas)
Products, photos and the WhatsApp number are saved in a free MongoDB Atlas database,
so nothing is lost when the free host restarts.

1. MongoDB Atlas (cloud.mongodb.com): sign up, create a FREE (M0) cluster.
   - Database Access: add a user (username + password, no special characters in the password).
   - Network Access: add IP 0.0.0.0/0 (allow from anywhere).
   - Connect > Drivers: copy the connection string (mongodb+srv://...) and put your password in it.
2. Put this folder on GitHub (package.json must be at the top level of the repo).
3. Render (render.com): New > Web Service > pick the repo.
   Build: npm install    Start: npm start    Instance type: Free
   Environment variables:
     ADMIN_PASSWORD = your strong password
     MONGODB_URI    = the Atlas connection string
4. Open https://YOUR-NAME.onrender.com/admin.html, log in, save your WhatsApp number, add products.

In the logs you should see "(storage: mongodb)". If you see "(storage: file)" the MONGODB_URI is missing.

Backup: in Admin > Store settings click "Download backup".

Optional: free uptimerobot.com monitor on /healthz every 5 minutes keeps the site awake (no slow first load).

## Security notes
- Set a strong ADMIN_PASSWORD. After 8 wrong tries an IP is locked out for 15 minutes.
- Never share the MONGODB_URI. If it leaks, change the Atlas user password.

## Handing over to the owner
- ADMIN_PASSWORD is only the FIRST password. The owner logs in at /admin.html and changes it under
  "Change admin password". After that the new password lives (hashed) in the database and the
  ADMIN_PASSWORD variable is no longer used.
- Forgot the password? Set RESET_ADMIN=1 once and redeploy: the password goes back to ADMIN_PASSWORD.
  Remove RESET_ADMIN right after, otherwise every restart resets it again.
- Customers can tap a product to preview it (photos, full description) before adding to cart.
- Each product can have up to 6 photos (Admin > Add/Edit product). The first one is the cover; tap the star on a photo to make it the cover. The shop list only loads the cover, the other photos load when a customer opens the preview.

## Hosting without sleeping (paid, e.g. Hostinger)
Hostinger Business web hosting or a Cloud plan can run this Express app (Node.js 18/20/22/24).
Create a Node.js web app from the GitHub repo, start command "npm start", and set the same
variables (ADMIN_PASSWORD, MONGODB_URI, MONGODB_DB=fidgix, NODE_ENV=production).
Keep MongoDB Atlas for the data. Check in the logs that it says (storage: mongodb).
