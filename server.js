const express = require('express');
const mysql = require('mysql2');
const bcrypt = require('bcrypt');
const session = require('express-session');
const bodyParser = require('body-parser');
const app = express();

const multer = require('multer');
const path = require('path');
const fs = require('fs');

// --- MULTER CONFIGURATION (File Uploads) ---
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'public/uploads/'); 
    },
    filename: (req, file, cb) => {
        cb(null, Date.now() + path.extname(file.originalname)); 
    }
});
const upload = multer({ storage: storage });

// --- 1. CONFIGURATION ---
app.set('view engine', 'ejs');
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static('public'));
app.use(session({
    secret: 'secret_key',
    resave: false,
    saveUninitialized: true
}));

// --- 2. DATABASE CONNECTION ---
const db = mysql.createConnection({
    host: 'localhost',
    user: 'root', 
    password: '', 
    database: 'social_mini_db'
});

db.connect((err) => {
    if (err) throw err;
    console.log('✅ Connected to MySQL Database');
});

// --- 3. MIDDLEWARE ---
function isAuthenticated(req, res, next) {
    if (req.session.userId) return next();
    res.redirect('/login');
}

// --- 4. AUTH ROUTES ---
app.get('/register', (req, res) => res.render('register'));

app.post('/register', async (req, res) => {
    const { username, password } = req.body;
    const hash = await bcrypt.hash(password, 10);
    db.query('INSERT INTO users (username, password) VALUES (?, ?)', [username, hash], (err) => {
        if (err) return res.send("Username taken or error.");
        res.redirect('/login');
    });
});

app.get('/login', (req, res) => res.render('login'));

app.post('/login', (req, res) => {
    const { username, password } = req.body;
    db.query('SELECT * FROM users WHERE username = ?', [username], async (err, result) => {
        if (err || result.length === 0) return res.redirect('/login');
        const match = await bcrypt.compare(password, result[0].password);
        if (match) {
            req.session.userId = result[0].id;
            req.session.username = result[0].username;
            res.redirect('/');
        } else {
            res.redirect('/login');
        }
    });
});

app.get('/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/login');
});

// --- 5. APP ROUTES ---

// --- HOME FEED (Updated: Always show stories) ---
app.get('/', isAuthenticated, (req, res) => {
    const myId = req.session.userId;

    // 1. Get My User Details
    db.query('SELECT * FROM users WHERE id = ?', [myId], (err, userResult) => {
        if (err) throw err;
        const currentUser = userResult[0];

        // 2. CHECK: Get my active story (To decide if we show "Add" or "View" for ME)
        const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
        
        db.query('SELECT * FROM stories WHERE user_id = ? AND created_at > ? LIMIT 1', [myId, oneDayAgo], (err, myStories) => {
            const myActiveStory = myStories.length > 0 ? myStories[0] : null;

            // 3. FETCH FRIENDS' STORIES (ALWAYS RUNS NOW)
            const storyQuery = `
                SELECT stories.*, users.username, users.profile_pic 
                FROM stories 
                JOIN users ON stories.user_id = users.id
                JOIN follows ON users.id = follows.following_id
                WHERE follows.follower_id = ? 
                AND stories.created_at > ?
                ORDER BY stories.created_at DESC`;

            db.query(storyQuery, [myId, oneDayAgo], (err, friendStories) => {
                
                // 4. Get Feed Posts
                const postSql = `
                    SELECT posts.*, users.username, users.profile_pic,
                    (SELECT COUNT(*) FROM likes WHERE likes.post_id = posts.id) as like_count,
                    (SELECT COUNT(*) FROM likes WHERE likes.post_id = posts.id AND likes.user_id = ?) as user_liked
                    FROM posts 
                    JOIN users ON posts.user_id = users.id 
                    ORDER BY posts.created_at DESC`;

                db.query(postSql, [myId], (err, posts) => {
                    db.query(`SELECT comments.*, users.username FROM comments JOIN users ON comments.user_id = users.id ORDER BY comments.created_at ASC`, (err, comments) => {
                        res.render('index', { 
                            posts: posts, 
                            comments: comments, 
                            user: currentUser,
                            stories: friendStories || [],
                            myStory: myActiveStory 
                        });
                    });
                });
            });
        });
    });
});

// --- ADD STORY ROUTE ---
app.post('/add-story', isAuthenticated, upload.single('story_media'), (req, res) => {
    if (!req.file) return res.redirect('/');
    
    db.query('INSERT INTO stories (user_id, media_url) VALUES (?, ?)', 
    [req.session.userId, req.file.filename], (err) => {
        res.redirect('/');
    });
});

// --- DELETE STORY ROUTE ---
app.post('/delete-story', isAuthenticated, (req, res) => {
    db.query('DELETE FROM stories WHERE user_id = ?', [req.session.userId], (err) => {
        res.redirect('/');
    });
});

// --- ADD COMMENT ---
app.post('/comment/:id', isAuthenticated, (req, res) => {
    const postId = req.params.id;
    const commentText = req.body.comment_text;
    const userId = req.session.userId;

    db.query('INSERT INTO comments (post_id, user_id, comment_text) VALUES (?, ?, ?)', 
    [postId, userId, commentText], (err) => {
        if (err) throw err;
        res.redirect('/');
    });
});

// --- SHARE POST ---
app.post('/share/:id', isAuthenticated, (req, res) => {
    const originalPostId = req.params.id;
    const myId = req.session.userId;

    db.query('SELECT * FROM posts WHERE id = ?', [originalPostId], (err, result) => {
        if (err || result.length === 0) return res.redirect('/');
        
        const originalPost = result[0];
        const newContent = `🔄 Shared a post: "${originalPost.content}"`;

        db.query('INSERT INTO posts (user_id, content, media_url, media_type) VALUES (?, ?, ?, ?)', 
        [myId, newContent, originalPost.media_url, originalPost.media_type], (err) => {
            res.redirect('/');
        });
    });
});

// --- CREATE POST ---
app.post('/create-post', isAuthenticated, upload.single('media'), (req, res) => {
    const { content } = req.body;
    const userId = req.session.userId;
    let mediaUrl = null;
    let mediaType = 'text';

    if (req.file) {
        mediaUrl = req.file.filename;
        const ext = path.extname(req.file.originalname).toLowerCase();
        if (ext === '.mp4' || ext === '.mov' || ext === '.avi') {
            mediaType = 'video';
        } else {
            mediaType = 'image';
        }
    }

    db.query('INSERT INTO posts (user_id, content, media_url, media_type) VALUES (?, ?, ?, ?)', 
    [userId, content, mediaUrl, mediaType], (err) => {
        if (err) throw err;
        res.redirect('/');
    });
});

// --- DELETE POST ---
app.post('/delete-post/:id', isAuthenticated, (req, res) => {
    const postId = req.params.id;
    const myId = req.session.userId;

    db.query('SELECT user_id FROM posts WHERE id = ?', [postId], (err, results) => {
        if (err || results.length === 0) return res.redirect('/');
        
        if (results[0].user_id === myId) {
            db.query('DELETE FROM posts WHERE id = ?', [postId], (err) => {
                if (err) throw err;
                res.redirect('/');
            });
        } else {
            res.status(403).send("You are not authorized to delete this post.");
        }
    });
});

// --- EDIT POST ---
app.get('/edit-post/:id', isAuthenticated, (req, res) => {
    const postId = req.params.id;
    const myId = req.session.userId;

    db.query('SELECT * FROM posts WHERE id = ?', [postId], (err, results) => {
        if (err || results.length === 0) return res.redirect('/');
        if (results[0].user_id !== myId) return res.redirect('/');

        res.render('edit-post', { post: results[0], user: req.session });
    });
});

app.post('/update-post/:id', isAuthenticated, (req, res) => {
    const postId = req.params.id;
    const myId = req.session.userId;
    const newContent = req.body.content;

    db.query('SELECT user_id FROM posts WHERE id = ?', [postId], (err, results) => {
        if (results[0].user_id === myId) {
            db.query('UPDATE posts SET content = ? WHERE id = ?', [newContent, postId], () => {
                res.redirect('/');
            });
        } else {
            res.redirect('/');
        }
    });
});

// --- LIKE / UNLIKE ---
app.post('/like/:id', isAuthenticated, (req, res) => {
    const postId = req.params.id;
    const userId = req.session.userId;

    db.query('SELECT * FROM likes WHERE user_id = ? AND post_id = ?', [userId, postId], (err, result) => {
        if (result.length > 0) {
            db.query('DELETE FROM likes WHERE user_id = ? AND post_id = ?', [userId, postId], () => res.redirect('/'));
        } else {
            db.query('INSERT INTO likes (user_id, post_id) VALUES (?, ?)', [userId, postId], () => res.redirect('/'));
        }
    });
});

// --- SEARCH USERS ---
app.get('/search', isAuthenticated, (req, res) => {
    const query = req.query.q;
    db.query('SELECT id, username, profile_pic FROM users WHERE username LIKE ?', [`%${query}%`], (err, results) => {
        res.render('search_results', { results: results, user: req.session, query: query });
    });
});

// --- VIEW OTHER PROFILE ---
app.get('/user/:id', isAuthenticated, (req, res) => {
    const otherUserId = req.params.id;
    const myId = req.session.userId;

    const userSql = `
        SELECT id, username, bio, profile_pic, 
        (SELECT COUNT(*) FROM follows WHERE follower_id = ? AND following_id = users.id) as is_following
        FROM users WHERE id = ?`;

    db.query(userSql, [myId, otherUserId], (err, userResult) => {
        if (err || userResult.length === 0) return res.redirect('/');
        
        db.query('SELECT * FROM posts WHERE user_id = ? ORDER BY created_at DESC', [otherUserId], (err, posts) => {
            res.render('public_profile', { profile: userResult[0], posts: posts, user: req.session });
        });
    });
});

// --- FOLLOW / UNFOLLOW ---
app.post('/follow/:id', isAuthenticated, (req, res) => {
    const targetId = req.params.id;
    const myId = req.session.userId;

    if (targetId == myId) return res.redirect('/');

    db.query('SELECT * FROM follows WHERE follower_id = ? AND following_id = ?', [myId, targetId], (err, result) => {
        if (result.length > 0) {
            db.query('DELETE FROM follows WHERE follower_id = ? AND following_id = ?', [myId, targetId], () => res.redirect(`/user/${targetId}`));
        } else {
            db.query('INSERT INTO follows (follower_id, following_id) VALUES (?, ?)', [myId, targetId], () => res.redirect(`/user/${targetId}`));
        }
    });
});

// --- EDIT PROFILE (Handles Profile Pic AND Cover Photo) ---
// We use upload.fields to accept multiple specific files
app.post('/edit-profile', isAuthenticated, upload.fields([{ name: 'profile_pic' }, { name: 'cover_photo' }]), (req, res) => {
    const { bio } = req.body;
    const userId = req.session.userId;

    // 1. Base Query: Always update Bio
    let sql = "UPDATE users SET bio = ?";
    let params = [bio];

    // 2. Check if Profile Picture was uploaded
    if (req.files['profile_pic']) {
        sql += ", profile_pic = ?";
        params.push(req.files['profile_pic'][0].filename);
    }

    // 3. Check if Cover Photo was uploaded
    if (req.files['cover_photo']) {
        sql += ", cover_photo = ?";
        params.push(req.files['cover_photo'][0].filename);
    }

    // 4. Finalize Query
    sql += " WHERE id = ?";
    params.push(userId);

    db.query(sql, params, (err) => {
        if (err) throw err;
        res.redirect('/profile');
    });
});
// --- MY PROFILE ---
app.get('/profile', isAuthenticated, (req, res) => {
    const myId = req.session.userId;

    // 1. Fetch User Details
    db.query('SELECT * FROM users WHERE id = ?', [myId], (err, userResult) => {
        if (err) throw err;
        
        // 2. Fetch User's Posts
        db.query('SELECT * FROM posts WHERE user_id = ? ORDER BY created_at DESC', [myId], (err, posts) => {
            if (err) throw err;

            // 3. Fetch Friends/Following
            const friendSql = `
                SELECT users.id, users.username, users.profile_pic 
                FROM users 
                JOIN follows ON users.id = follows.following_id 
                WHERE follows.follower_id = ?`;
                
            db.query(friendSql, [myId], (err, friends) => {
                if (err) throw err;

                // Render page
                res.render('profile', { 
                    user: userResult[0], 
                    posts: posts,
                    friends: friends 
                });
            });
        });
    });
});

// START SERVER
app.listen(3000, () => {
    console.log('🚀 Server running on http://localhost:3000');
});