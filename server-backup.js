// CENTERS
app.get('/api/centers.php', auth, async (req, res) => {
  try {
    const [data] = await pool.query(`
      SELECT c.*,
        COALESCE((
          SELECT quantity FROM inventory i
          JOIN commodities cm ON cm.id = i.commodity_id
          WHERE i.warehouse = c.code AND cm.name = 'Rice'
          LIMIT 1
        ), 0) AS rice,
        COALESCE((
          SELECT quantity FROM inventory i
          JOIN commodities cm ON cm.id = i.commodity_id
          WHERE i.warehouse = c.code AND cm.name = 'Wheat'
          LIMIT 1
        ), 0) AS wheat,
        COALESCE((
          SELECT quantity FROM inventory i
          JOIN commodities cm ON cm.id = i.commodity_id
          WHERE i.warehouse = c.code AND cm.name = 'Sugar'
          LIMIT 1
        ), 0) AS sugar
      FROM centers c
      ORDER BY c.id
    `);

    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
});

// QUOTA
app.get('/api/quota.php', auth, async (req, res) => {
  try {
    const user = await currentUser(req);
    const beneficiaryId = Number(
      req.query.beneficiary_id || user.beneficiary_id
    );

    if (!beneficiaryId) {
      return res.status(400).json({
        success: false,
        message: 'Beneficiary not linked.'
      });
    }

    const [quota] = await pool.query(`
      SELECT q.*, c.name, c.unit,
        COALESCE((
          SELECT SUM(t.quantity)
          FROM transactions t
          WHERE t.beneficiary_id = q.beneficiary_id
            AND t.commodity_id = q.commodity_id
            AND MONTH(t.transaction_date) = MONTH(CURDATE())
            AND YEAR(t.transaction_date) = YEAR(CURDATE())
            AND t.status = 'Completed'
        ), 0) AS collected
      FROM quotas q
      JOIN commodities c ON c.id = q.commodity_id
      WHERE q.beneficiary_id = ?
    `, [beneficiaryId]);

    quota.forEach(item => {
      item.remaining = Math.max(
        0,
        Number(item.allocated) - Number(item.collected)
      );
    });

    res.json({
      success: true,
      month: new Date().toLocaleString('en-IN', {
        month: 'long',
        year: 'numeric'
      }),
      user: { name: user.name },
      quota
    });
  } catch (error) {
    sendError(res, error);
  }
});

// PROFILE
app.get('/api/profile.php', auth, async (req, res) => {
  try {
    const user = await currentUser(req);

    if (!user.beneficiary_id) {
      return res.status(400).json({
        success: false,
        message: 'No beneficiary profile linked.'
      });
    }

    const [rows] = await pool.query(
      'SELECT * FROM beneficiaries WHERE id = ?',
      [user.beneficiary_id]
    );

    res.json({ success: true, user: rows[0] });
  } catch (error) {
    sendError(res, error);
  }
});

// NOTIFICATIONS
app.get('/api/notifications.php', auth, async (req, res) => {
  try {
    const [data] = await pool.query(`
      SELECT
        'warning' AS type,
        CONCAT(c.name, ' stock is low') AS title,
        CONCAT(
          'Only ', i.quantity, ' ', c.unit,
          ' remaining at ', i.warehouse, '.'
        ) AS message,
        NOW() AS created_at
      FROM inventory i
      JOIN commodities c ON c.id = i.commodity_id
      WHERE i.quantity <= i.reorder_level
      ORDER BY i.quantity ASC
    `);

    if (!data.length) {
      data.push({
        type: 'info',
        title: 'System is healthy',
        message: 'No active low-stock alerts at this time.',
        created_at: new Date()
      });
    }

    res.json({ success: true, data });
  } catch (error) {
    sendError(res, error);
  }
});

// ANALYTICS
app.get('/api/analytics.php', auth, async (req, res) => {
  try {
    const [[summary]] = await pool.query(`
      SELECT
        COUNT(*) AS transactions,
        COUNT(DISTINCT beneficiary_id) AS families,
        COALESCE(SUM(quantity), 0) AS quantity
      FROM transactions
    `);

    const [[centerCount]] = await pool.query(
      "SELECT COUNT(*) AS centers FROM centers WHERE status = 'Active'"
    );

    const [by_commodity] = await pool.query(`
      SELECT
        c.name AS commodity,
        COUNT(t.id) AS transactions,
        ROUND(COALESCE(SUM(t.quantity), 0), 2) AS quantity
      FROM commodities c
      LEFT JOIN transactions t ON t.commodity_id = c.id
      GROUP BY c.id
      ORDER BY quantity DESC
    `);

    res.json({
      success: true,
      summary: { ...summary, centers: centerCount.centers },
      by_commodity
    });
  } catch (error) {
    sendError(res, error);
  }
});

// GET GRIEVANCES
app.get('/api/grievances.php', auth, async (req, res) => {
  try {
    const user = await currentUser(req);
    let rows;

    if (user.role === 'Admin') {
      [rows] = await pool.query(`
        SELECT g.*, b.name AS beneficiary_name
        FROM grievances g
        JOIN beneficiaries b ON b.id = g.beneficiary_id
        ORDER BY g.id DESC
      `);
    } else {
      [rows] = await pool.query(`
        SELECT g.*, b.name AS beneficiary_name
        FROM grievances g
        JOIN beneficiaries b ON b.id = g.beneficiary_id
        WHERE g.beneficiary_id = ?
        ORDER BY g.id DESC
      `, [user.beneficiary_id]);
    }

    res.json({ success: true, data: rows });
  } catch (error) {
    sendError(res, error);
  }
});

// SUBMIT OR UPDATE GRIEVANCES
app.post('/api/grievances.php', auth, async (req, res) => {
  try {
    const user = await currentUser(req);
    const action = req.body.action || '';

    if (user.role === 'Beneficiary' && !action) {
      const category = String(req.body.category || 'Other').trim();
      const description = String(req.body.description || '').trim();
      const subject = String(
        req.body.subject || category || 'General grievance'
      ).trim();

      if (!description) {
        return res.status(422).json({
          success: false,
          message: 'Please enter a description.'
        });
      }

      if (!user.beneficiary_id) {
        return res.status(400).json({
          success: false,
          message: 'Your user account is not linked to a beneficiary profile.'
        });
      }

      await pool.query(`
        INSERT INTO grievances
          (beneficiary_id, subject, category, description, status, priority)
        VALUES (?, ?, ?, ?, 'Pending', 'Normal')
      `, [user.beneficiary_id, subject, category, description]);

      return res.json({
        success: true,
        message: 'Grievance submitted successfully.'
      });
    }

    if (user.role === 'Admin' && action === 'next_status') {
      const id = Number(req.body.id);

      if (!Number.isInteger(id) || id < 1) {
        return res.status(422).json({
          success: false,
          message: 'A valid grievance ID is required.'
        });
      }

      const [rows] = await pool.query(
        'SELECT status FROM grievances WHERE id = ? LIMIT 1',
        [id]
      );

      if (!rows.length) {
        return res.status(404).json({
          success: false,
          message: 'Grievance not found.'
        });
      }

      const nextStatus = {
        Pending: 'In Review',
        'In Progress': 'In Review',
        'In Review': 'Resolved',
        Resolved: 'Resolved',
        Rejected: 'Rejected'
      }[rows[0].status] || 'In Review';

      await pool.query(
        'UPDATE grievances SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [nextStatus, id]
      );

      return res.json({
        success: true,
        message: 'Grievance status updated to ' + nextStatus + '.',
        status: nextStatus
      });
    }

    if (user.role === 'Admin' && req.body.id && req.body.status) {
      const id = Number(req.body.id);
      const status = String(req.body.status).trim();
      const allowed = [
        'Pending',
        'In Progress',
        'In Review',
        'Resolved',
        'Rejected'
      ];

      if (!Number.isInteger(id) || id < 1 || !allowed.includes(status)) {
        return res.status(422).json({
          success: false,
          message: 'Invalid grievance ID or status.'
        });
      }

      const resolution = String(req.body.resolution || '').trim();

      await pool.query(
        'UPDATE grievances SET status = ?, resolution = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [status, resolution, id]
      );

      return res.json({
        success: true,
        message: 'Grievance updated successfully.',
        status
      });
    }

    res.status(400).json({
      success: false,
      message: 'Invalid request.'
    });
  } catch (error) {
    sendError(res, error);
  }
});

// HEALTH CHECK
app.get('/api/health', (req, res) => {
  res.json({
    success: true,
    message: 'SmartPDS API is running'
  });
});

// HOME PAGE
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// UNKNOWN ROUTES
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({
      success: false,
      message: 'API route not found.'
    });
  }

  res.sendFile(path.join(__dirname, 'index.html'));
});

// START SERVER
async function startServer() {
  try {
    const conn = await pool.getConnection();
    await conn.ping();
    conn.release();
    console.log('MySQL connection successful.');
  } catch (error) {
    console.error('MySQL connection failed:', error.message);
    console.error('Check DB_HOST, DB_USER, DB_PASSWORD and DB_NAME.');
  }

  const server = app.listen(PORT, () => {
    console.log(`SmartPDS Node.js running at http://localhost:${PORT}`);
  });

  server.on('error', error => {
    if (error.code === 'EADDRINUSE') {
      console.error(
        `Port ${PORT} is already in use. Stop the other server or change PORT.`
      );
    } else {
      console.error('Server startup error:', error);
    }
  });
}

startServer();