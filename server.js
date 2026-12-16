const express = require('express');
const session = require('express-session');
const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'smartpds',
  waitForConnections: true,
  connectionLimit: 10,
  dateStrings: true
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'smartpds-demo-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 8 }
}));
app.use(express.static(path.join(__dirname)));

function auth(req,res,next){
  if(!req.session.userId) return res.status(401).json({success:false,message:'Authentication required.'});
  next();
}
async function currentUser(req){
  const [rows]=await pool.query('SELECT * FROM users WHERE id=?',[req.session.userId]);
  return rows[0] || null;
}
function sendError(res,e,msg='Server error'){
  console.error(e);
  res.status(500).json({success:false,message:msg});
}

// Login
app.post('/api/login.php', async (req,res)=>{
  try{
    const {username,password}=req.body;
    if(!username || !password) return res.status(422).json({success:false,message:'Username and password are required.'});
    const [rows]=await pool.query("SELECT * FROM users WHERE username=? AND status='active' LIMIT 1",[username]);
    const row=rows[0];
    if(!row) return res.status(401).json({success:false,message:'Invalid username or password.'});
    let ok=false;
    if(row.password_hash.startsWith('DEMO:')){
      ok=row.password_hash.slice(5)===password;
      if(ok) await pool.query('UPDATE users SET password_hash=? WHERE id=?',[await bcrypt.hash(password,10),row.id]);
    }else ok=await bcrypt.compare(password,row.password_hash);
    if(!ok) return res.status(401).json({success:false,message:'Invalid username or password.'});
    req.session.userId=row.id;
    delete row.password_hash;
    res.json({success:true,user:row});
  }catch(e){sendError(res,e,'Login failed. Check MySQL/database setup.')}
});

// Dashboard
app.get('/api/dashboard.php',auth,async(req,res)=>{
 try{
  const [[beneficiaries]] = await pool.query("SELECT COUNT(*) n FROM beneficiaries WHERE status='active'");
  const [[stock_items]] = await pool.query("SELECT COUNT(*) n FROM inventory");
  const [[distributions]] = await pool.query("SELECT COUNT(*) n FROM transactions");
  const [[low_stock]] = await pool.query("SELECT COUNT(*) n FROM inventory WHERE quantity<=reorder_level");
  const [recent_transactions]=await pool.query(`SELECT t.transaction_no,b.name beneficiary_name,c.name commodity_name,
    CONCAT(t.quantity,' ',c.unit) quantity,DATE_FORMAT(t.transaction_date,'%d-%m-%Y') transaction_date
    FROM transactions t JOIN beneficiaries b ON b.id=t.beneficiary_id JOIN commodities c ON c.id=t.commodity_id
    ORDER BY t.id DESC LIMIT 8`);
  const [alerts]=await pool.query(`SELECT c.name,i.quantity,c.unit,i.warehouse FROM inventory i
    JOIN commodities c ON c.id=i.commodity_id WHERE i.quantity<=i.reorder_level ORDER BY i.quantity ASC`);
  res.json({success:true,stats:{beneficiaries:beneficiaries.n,stock_items:stock_items.n,distributions:distributions.n,low_stock:low_stock.n},recent_transactions,alerts});
 }catch(e){sendError(res,e)}
});

// Beneficiaries
app.get('/api/beneficiaries.php',auth,async(req,res)=>{
 try{
  const s=(req.query.search||'').trim(), like=`%${s}%`;
  const [data]=await pool.query(`SELECT id,ration_card_no,name,family_members,village,phone,card_type,status
    FROM beneficiaries WHERE status='active' AND (name LIKE ? OR ration_card_no LIKE ? OR village LIKE ?) ORDER BY id DESC`,[like,like,like]);
  res.json({success:true,data});
 }catch(e){sendError(res,e)}
});
app.post('/api/beneficiaries.php',auth,async(req,res)=>{
 try{
  const u=await currentUser(req); if(u.role!=='Admin') return res.status(403).json({success:false,message:'Admin access required.'});
  const {ration_card_no,name,family_members,village,phone,card_type='PHH'}=req.body;
  await pool.query(`INSERT INTO beneficiaries(ration_card_no,name,family_members,village,phone,card_type) VALUES(?,?,?,?,?,?)`,
    [ration_card_no,name,Number(family_members),village,phone||'',card_type]);
  res.json({success:true,message:'Beneficiary added successfully.'});
 }catch(e){res.status(400).json({success:false,message:'Could not save beneficiary. Ration card may already exist.'})}
});

// Commodities
app.get('/api/commodities.php',auth,async(req,res)=>{
 try{const [data]=await pool.query("SELECT id,name,unit,category FROM commodities WHERE status='active' ORDER BY name");res.json({success:true,data})}
 catch(e){sendError(res,e)}
});

// Inventory
app.get('/api/inventory.php',auth,async(req,res)=>{
 try{const [data]=await pool.query(`SELECT i.id,c.name,i.warehouse,i.quantity,c.unit,i.reorder_level,
 CASE WHEN i.quantity<=i.reorder_level THEN 'Low Stock' ELSE 'In Stock' END status
 FROM inventory i JOIN commodities c ON c.id=i.commodity_id ORDER BY c.name`);
 res.json({success:true,data})}catch(e){sendError(res,e)}
});

// Transactions
app.get('/api/transactions.php',auth,async(req,res)=>{
 try{
  const u=await currentUser(req); let where='',args=[];
  if(u.role==='Beneficiary'){where=' WHERE t.beneficiary_id=?';args=[u.beneficiary_id]}
  const [data]=await pool.query(`SELECT t.transaction_no,b.name beneficiary_name,b.ration_card_no,c.name commodity_name,
   CONCAT(t.quantity,' ',c.unit) quantity,DATE_FORMAT(t.transaction_date,'%d-%m-%Y') transaction_date,t.status
   FROM transactions t JOIN beneficiaries b ON b.id=t.beneficiary_id JOIN commodities c ON c.id=t.commodity_id
   ${where} ORDER BY t.id DESC`,args);
  res.json({success:true,data});
 }catch(e){sendError(res,e)}
});

// Distribution
app.post('/api/distribution.php',auth,async(req,res)=>{
 const conn=await pool.getConnection();
 try{
  const u=await currentUser(req); if(!['Admin','Distributor'].includes(u.role)) return res.status(403).json({success:false,message:'Distributor/Admin access required.'});
  const {beneficiary_id,commodity_id,quantity,verification_method='OTP'}=req.body;
  const bid=Number(beneficiary_id),cid=Number(commodity_id),qty=Number(quantity);
  if(!bid||!cid||qty<=0)return res.status(422).json({success:false,message:'Select beneficiary, commodity and valid quantity.'});
  await conn.beginTransaction();
  const [br]=await conn.query("SELECT b.* FROM beneficiaries b WHERE b.id=? AND b.status='active'",[bid]);
  if(!br[0]){await conn.rollback();return res.status(404).json({success:false,message:'Beneficiary not found.'})}
  const [sr]=await conn.query(`SELECT i.id,i.quantity,c.name,c.unit FROM inventory i JOIN commodities c ON c.id=i.commodity_id
    WHERE i.commodity_id=? LIMIT 1 FOR UPDATE`,[cid]);
  const stock=sr[0];
  if(!stock||Number(stock.quantity)<qty){await conn.rollback();return res.status(400).json({success:false,message:'Insufficient inventory for this commodity.'})}
  const no='TXN-'+new Date().toISOString().slice(0,10).replaceAll('-','')+'-'+crypto.randomBytes(3).toString('hex').toUpperCase();
  await conn.query(`INSERT INTO transactions(transaction_no,beneficiary_id,commodity_id,quantity,transaction_date,status,remarks,verification_method)
    VALUES(?,?,?,?,CURDATE(),'Completed','Verified distribution',?)`,[no,bid,cid,qty,verification_method]);
  await conn.query("UPDATE inventory SET quantity=quantity-? WHERE id=?",[qty,stock.id]);
  await conn.commit();
  res.json({success:true,message:'Distribution recorded successfully.',transaction:{
    transaction_no:no,date_time:new Date().toLocaleString('en-IN'),beneficiary_name:br[0].name,ration_card_no:br[0].ration_card_no,
    commodity_name:stock.name,quantity:qty,unit:stock.unit,verification_method
  }});
 }catch(e){await conn.rollback().catch(()=>{});sendError(res,e,'Distribution could not be recorded.')}finally{conn.release()}
});

// Centers
app.get('/api/centers.php',auth,async(req,res)=>{
 try{
  const [data]=await pool.query(`SELECT c.*,
  COALESCE((SELECT quantity FROM inventory i JOIN commodities cm ON cm.id=i.commodity_id WHERE i.warehouse=c.code AND cm.name='Rice' LIMIT 1),0) rice,
  COALESCE((SELECT quantity FROM inventory i JOIN commodities cm ON cm.id=i.commodity_id WHERE i.warehouse=c.code AND cm.name='Wheat' LIMIT 1),0) wheat,
  COALESCE((SELECT quantity FROM inventory i JOIN commodities cm ON cm.id=i.commodity_id WHERE i.warehouse=c.code AND cm.name='Sugar' LIMIT 1),0) sugar
  FROM centers c ORDER BY c.id`);
  res.json({success:true,data})
 }catch(e){sendError(res,e)}
});

// Quota
app.get('/api/quota.php',auth,async(req,res)=>{
 try{
  const u=await currentUser(req), bid=Number(req.query.beneficiary_id||u.beneficiary_id);
  if(!bid)return res.status(400).json({success:false,message:'Beneficiary not linked.'});
  const [quota]=await pool.query(`SELECT q.*,c.name,c.unit,
   COALESCE((SELECT SUM(t.quantity) FROM transactions t WHERE t.beneficiary_id=q.beneficiary_id AND t.commodity_id=q.commodity_id
   AND MONTH(t.transaction_date)=MONTH(CURDATE()) AND YEAR(t.transaction_date)=YEAR(CURDATE()) AND t.status='Completed'),0) collected
   FROM quotas q JOIN commodities c ON c.id=q.commodity_id WHERE q.beneficiary_id=?`,[bid]);
  quota.forEach(x=>x.remaining=Math.max(0,Number(x.allocated)-Number(x.collected)));
  res.json({success:true,month:new Date().toLocaleString('en-IN',{month:'long',year:'numeric'}),user:{name:u.name},quota})
 }catch(e){sendError(res,e)}
});

// Profile
app.get('/api/profile.php',auth,async(req,res)=>{
 try{const u=await currentUser(req);if(!u.beneficiary_id)return res.status(400).json({success:false,message:'No beneficiary profile linked.'});
 const [rows]=await pool.query("SELECT * FROM beneficiaries WHERE id=?",[u.beneficiary_id]);res.json({success:true,user:rows[0]})}catch(e){sendError(res,e)}
});

// Notifications
app.get('/api/notifications.php',auth,async(req,res)=>{
 try{
  const [data]=await pool.query(`SELECT 'warning' type,CONCAT(c.name,' stock is low') title,
  CONCAT('Only ',i.quantity,' ',c.unit,' remaining at ',i.warehouse,'.') message,NOW() created_at
  FROM inventory i JOIN commodities c ON c.id=i.commodity_id WHERE i.quantity<=i.reorder_level ORDER BY i.quantity ASC`);
  if(!data.length)data.push({type:'info',title:'System is healthy',message:'No active low-stock alerts at this time.',created_at:new Date()});
  res.json({success:true,data})
 }catch(e){sendError(res,e)}
});

// Analytics
app.get('/api/analytics.php',auth,async(req,res)=>{
 try{
  const [[a]]=await pool.query("SELECT COUNT(*) transactions,COUNT(DISTINCT beneficiary_id) families,COALESCE(SUM(quantity),0) quantity FROM transactions");
  const [[c]]=await pool.query("SELECT COUNT(*) centers FROM centers WHERE status='Active'");
  const [by_commodity]=await pool.query(`SELECT c.name commodity,COUNT(t.id) transactions,ROUND(COALESCE(SUM(t.quantity),0),2) quantity
   FROM commodities c LEFT JOIN transactions t ON t.commodity_id=c.id GROUP BY c.id ORDER BY quantity DESC`);
  res.json({success:true,summary:{...a,centers:c.centers},by_commodity})
 }catch(e){sendError(res,e)}
});

// Grievances
app.get('/api/grievances.php',auth,async(req,res)=>{
 try{
  const u=await currentUser(req);
  let rows;
  if(u.role==='Admin')[rows]=await pool.query("SELECT g.*,b.name beneficiary_name FROM grievances g JOIN beneficiaries b ON b.id=g.beneficiary_id ORDER BY g.id DESC");
  else [rows]=await pool.query("SELECT g.*,b.name beneficiary_name FROM grievances g JOIN beneficiaries b ON b.id=g.beneficiary_id WHERE g.beneficiary_id=? ORDER BY g.id DESC",[u.beneficiary_id]);
  res.json({success:true,data:rows})
 }catch(e){sendError(res,e)}
});
app.post('/api/grievances.php',auth,async(req,res)=>{
 try{
  const u=await currentUser(req), action=req.body.action||'';
  if(u.role==='Beneficiary'&&!action){
   const {category='Other',description=''}=req.body;if(!description.trim())return res.status(422).json({success:false,message:'Please enter a description.'});
   await pool.query("INSERT INTO grievances(beneficiary_id,category,description,status) VALUES(?,?,?,'Pending')",[u.beneficiary_id,category,description]);
   return res.json({success:true,message:'Grievance submitted successfully.'});
  }
  if(u.role==='Admin'&&action==='next_status'){
   const [rows]=await pool.query("SELECT status FROM grievances WHERE id=?",[Number(req.body.id)]);
   const next={Pending:'In Review','In Review':'Resolved',Resolved:'Resolved'}[rows[0]?.status]||'Resolved';
   await pool.query("UPDATE grievances SET status=? WHERE id=?",[next,Number(req.body.id)]);
   return res.json({success:true,message:'Grievance status updated.'});
  }
  res.status(400).json({success:false,message:'Invalid request.'});
 }catch(e){sendError(res,e)}
});

// SPA/static fallback
app.get('/',(req,res)=>res.sendFile(path.join(__dirname,'index.html')));
app.use((req,res,next)=>{
 if(req.path.startsWith('/api/')) return res.status(404).json({success:false,message:'API route not found.'});
 res.sendFile(path.join(__dirname,'index.html'));
});

app.listen(PORT,()=>console.log(`SmartPDS Node.js running at http://localhost:${PORT}`));
