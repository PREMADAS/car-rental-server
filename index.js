require('dotenv').config();
const express = require('express');
const cors = require('cors');
const Stripe = require("stripe");
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const cookieParser = require('cookie-parser');
const { OAuth2Client } = require('google-auth-library');
const { MongoClient, ServerApiVersion, ObjectId } = require('mongodb');

const app = express();


app.set('trust proxy', 1);

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

app.use(
    cors({
        origin: [
            "http://localhost:5173",
            "http://localhost:3000",
            "https://car-rental-platform-client.vercel.app"
        ],
        credentials: true
    })
);

app.use(express.json());
app.use(cookieParser());

const PORT = process.env.PORT || 5000;
const uri = process.env.MONGODB_URI;
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
 

// MongoDB Client Setup
const client = new MongoClient(uri, {
    serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
    },
});


let carCollection, addCarCollection, exploreCarCollection, userCollection, bookingsCollection;

async function connectDB() {
    if (!carCollection) {
        await client.connect();
        const db = client.db("Car-Rental");
        carCollection = db.collection("available-car");
        addCarCollection = db.collection("add-car");
        exploreCarCollection = db.collection("explore-car");
        userCollection = db.collection("users");
        bookingsCollection = db.collection("bookings");
        console.log("Connected to MongoDB!");
    }
}


app.use(async (req, res, next) => {
    try {
        await connectDB();
        next();
    } catch (err) {
        res.status(500).send({ message: "Database Connection Error", error: err.message });
    }
});


const cookieOptions = {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/",
};


const verifyToken = async (req, res, next) => {
    try {
        const token = req.cookies?.token;

        if (!token) {
            return res.status(401).send({
                message: "Unauthorized access"
            });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        const user = await userCollection.findOne({
            email: decoded.email
        });

        if (!user) {
            return res.status(401).send({
                message: "User not found"
            });
        }

        if (user.isBlocked) {
            return res.status(403).send({
                message: "Your account has been blocked"
            });
        }

        req.decoded = decoded;
        next();

    } catch (error) {
        return res.status(401).send({
            message: "Unauthorized access"
        });
    }
};
const verifyOwner = async (req, res, next) => {
    try {
        const user = await userCollection.findOne({ email: req.decoded.email });
        if (!user || user.role !== "owner") {
            return res.status(403).send({ message: "Owner access only" });
        }
        req.user = user;
        next();
    } catch (error) {
        res.status(500).send({ message: "Something went wrong" });
    }
};

const verifyAdmin = async (req, res, next) => {
    try {
        const user = await userCollection.findOne({
            email: req.decoded.email
        });

        if (!user || user.role !== "admin") {
            return res.status(403).send({
                message: "Admin access only"
            });
        }

        req.user = user;
        next();

    } catch (error) {
        console.error("Admin verification error:", error);
        res.status(500).send({
            message: "Admin verification failed"
        });
    }
};
app.get("/admin/users", verifyToken, verifyAdmin, async (req, res) => {
    try {
        const users = await userCollection.find(
            {},
            {
                projection: {
                    password: 0
                }
            }
        ).toArray();

        res.send(users);

    } catch (error) {
        console.error("Fetch users error:", error);
        res.status(500).send({
            message: "Failed to fetch users"
        });
    }
});

app.patch("/admin/users/:id/role", verifyToken, verifyAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const { role } = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid user ID"
            });
        }

        const allowedRoles = ["user", "owner", "admin"];

        if (!allowedRoles.includes(role)) {
            return res.status(400).send({
                message: "Invalid role"
            });
        }

        // Admin নিজের role পরিবর্তন করতে পারবে না
        if (id === req.user._id.toString()) {
            return res.status(403).send({
                message: "You cannot change your own role"
            });
        }

        const result = await userCollection.updateOne(
            { _id: new ObjectId(id) },
            { $set: { role: role } }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                message: "User not found"
            });
        }

        res.send({
            success: true,
            message: "User role updated successfully"
        });

    } catch (error) {
        console.error("Role update error:", error);
        res.status(500).send({
            message: "Failed to update role"
        });
    }
});
app.patch("/admin/users/:id/block", verifyToken, verifyAdmin, async (req, res) => {
    try {
        const { id } = req.params;
        const { isBlocked } = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({
                message: "Invalid user ID"
            });
        }

        if (typeof isBlocked !== "boolean") {
            return res.status(400).send({
                message: "Invalid block status"
            });
        }

        // Admin নিজের account block করতে পারবে না
        if (id === req.user._id.toString()) {
            return res.status(403).send({
                message: "You cannot block your own account"
            });
        }

        const result = await userCollection.updateOne(
            { _id: new ObjectId(id) },
            {
                $set: {
                    isBlocked: isBlocked
                }
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                message: "User not found"
            });
        }

        res.send({
            success: true,
            message: isBlocked
                ? "User blocked successfully"
                : "User unblocked successfully"
        });

    } catch (error) {
        console.error("Block user error:", error);
        res.status(500).send({
            message: "Failed to update user status"
        });
    }
});


app.get('/', (req, res) => {
    res.send("Server is running successfully");
});


app.post('/register', async (req, res) => {
    try {
        const { name, email, photoURL, password } = req.body;
        if (!name || !email || !password || password.length < 6) {
            return res.status(400).send({ message: "Invalid input" });
        }

        const existingUser = await userCollection.findOne({ email });
        if (existingUser) {
            return res.status(400).send({ message: "User already exists" });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        const newUser = {
            name,
            email,
            photoURL,
            password: hashedPassword,
            role: "user",
            createdAt: new Date()
        };
        await userCollection.insertOne(newUser);

        res.status(201).send({ message: "User registered successfully" });
    } catch (error) {
        res.status(500).send({ message: "Something went wrong" });
    }
});

app.post('/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        const user = await userCollection.findOne({ email });
        if (!user) {
            return res.status(401).send({ message: "Invalid email or password" });
        }

        const isPasswordValid = await bcrypt.compare(password, user.password);
        if (!isPasswordValid) {
            return res.status(401).send({ message: "Invalid email or password" });
        }

        const token = jwt.sign(
            { email: user.email, id: user._id },
            process.env.JWT_SECRET,
            { expiresIn: '7d' }
        );

        res.cookie('token', token, cookieOptions);

       res.send({ message: "Login successful", user: { name: user.name, email: user.email, role: user.role || "user" } });
    } catch (error) {
        res.status(500).send({ message: "Something went wrong" });
    }
});

app.post('/google-login', async (req, res) => {
    try {
        const { credential } = req.body;
        const ticket = await googleClient.verifyIdToken({
            idToken: credential,
            audience: process.env.GOOGLE_CLIENT_ID,
        });

        const payload = ticket.getPayload();
        const { email, name, picture } = payload;

        let user = await userCollection.findOne({ email });
        if (!user) {
            const newUser = {
                name,
                email,
                photoURL: picture,
                password: null,
                provider: "google",
                role: "user",
                createdAt: new Date(),
            };
            const result = await userCollection.insertOne(newUser);
            user = { ...newUser, _id: result.insertedId };
        }

        const token = jwt.sign(
            { email: user.email, id: user._id },
            process.env.JWT_SECRET,
            { expiresIn: '7d' }
        );

        res.cookie('token', token, cookieOptions);

        res.send({
           message: "Google login successful",
           user: { name: user.name, email: user.email, role: user.role || "user" },
       });
    } catch (error) {
        res.status(500).send({ message: "Something went wrong" });
    }
});

app.post('/logout', (req, res) => {
    res.clearCookie('token', cookieOptions);
    res.send({ message: "Logged out successfully" });
});

// App / Car Routes
app.get('/cars', async (req, res) => {
    const result = await carCollection.find().toArray();
    res.send(result);
});

app.get('/cars/:id', async (req, res) => {
    const id = req.params.id;
    const query = { _id: new ObjectId(id) };
    const result = await carCollection.findOne(query);
    res.send(result);
});

app.post("/new", verifyToken, verifyOwner, async (req, res) => {
    try {
        const {
            name,
            pricePerDay,
            carType,
            image,
            seatCapacity,
            location,
            description,
            available
        } = req.body;

        // Validation
        if (
            !name ||
            !pricePerDay ||
            !carType ||
            !image ||
            !seatCapacity ||
            !location ||
            !description ||
            !available
        ) {
            return res.status(400).send({
                success: false,
                message: "Please provide all required fields"
            });
        }

        const newCar = {
            name,
            pricePerDay: Number(pricePerDay),
            carType,
            image,
            seatCapacity: Number(seatCapacity),
            location,
            description,
            available,
            email: req.decoded.email,
            booking_count: 0,
            createdAt: new Date()
        };

        const result = await addCarCollection.insertOne(newCar);

        res.status(201).send({
            success: true,
            message: "Car added successfully",
            insertedId: result.insertedId
        });

    } catch (error) {
        console.error("ADD CAR ERROR:", error);

        res.status(500).send({
            success: false,
            message: error.message
        });
    }
});

app.get('/my-added-cars', verifyToken, async (req, res) => {
    const email = req.query.email;
    if (req.decoded.email !== email) {
        return res.status(403).send({ message: "Forbidden access" });
    }
    const query = { email: email };
    const result = await addCarCollection.find(query).toArray();
    res.send(result);
});

app.get('/my-added-cars/:id', verifyToken, async (req, res) => {
    try {
        const id = req.params.id;
        const query = { _id: new ObjectId(id) };
        const car = await addCarCollection.findOne(query);

        if (!car) {
            return res.status(404).send({ message: "Car not found" });
        }
        if (car.email !== req.decoded.email) {
            return res.status(403).send({ message: "Forbidden access" });
        }

        res.send(car);
    } catch (error) {
        res.status(500).send({ message: "Something went wrong" });
    }
});

app.patch('/my-added-cars/:id', verifyToken, async (req, res) => {
    try {
        const id = req.params.id;
        const query = { _id: new ObjectId(id) };

        const existingCar = await addCarCollection.findOne(query);
        if (!existingCar) {
            return res.status(404).send({ message: "Car not found" });
        }
        if (existingCar.email !== req.decoded.email) {
            return res.status(403).send({ message: "Forbidden access" });
        }

        const { pricePerDay, description, available, image, carType, location } = req.body;
        const updateDoc = {
            $set: {
                pricePerDay: Number(pricePerDay),
                description,
                available,
                image,
                carType,
                location,
            },
        };

        const result = await addCarCollection.updateOne(query, updateDoc);
        res.send(result);
    } catch (error) {
        res.status(500).send({ message: "Something went wrong" });
    }
});

app.delete('/my-added-cars/:id', verifyToken, async (req, res) => {
    try {
        const id = req.params.id;
        const query = { _id: new ObjectId(id) };

        const existingCar = await addCarCollection.findOne(query);
        if (!existingCar) {
            return res.status(404).send({ message: "Car not found" });
        }
        if (existingCar.email !== req.decoded.email) {
            return res.status(403).send({ message: "Forbidden access" });
        }

        const result = await addCarCollection.deleteOne(query);
        res.send(result);
    } catch (error) {
        res.status(500).send({ message: "Something went wrong" });
    }
});

app.get('/me', verifyToken, async (req, res) => {
    const user = await userCollection.findOne({ email: req.decoded.email });
    if (!user) {
        return res.status(404).send({ message: "User not found" });
    }
    res.send({
        _id: user._id,
        name: user.name,
        email: user.email,
        photoURL: user.photoURL,
        role: user.role || "user",
    });
});

app.get('/explore/:id', async (req, res) => {
    const id = req.params.id;
    const query = { _id: new ObjectId(id) };
    const result = await exploreCarCollection.findOne(query);
    res.send(result);
});

app.get('/explore', async (req, res) => {
    try {
        const { search, type, available } = req.query;
        const query = {};

        if (search) {
            query.$or = [
                { brand: { $regex: search, $options: "i" } },
                { model: { $regex: search, $options: "i" } },
            ];
        }

        if (type) {
            query.category = { $in: type.split(",") };
        }
        if (available !== undefined) {
            query.available = available === "true";
        }

        const result = await exploreCarCollection.find(query).toArray();
        res.send(result);
    } catch (error) {
        res.status(500).send({ message: "Something went wrong" });
    }
});

// Create a new booking
app.post("/bookings", verifyToken, async (req, res) => {
    try {
        const booking = req.body;

        if (booking.userEmail && booking.userEmail !== req.decoded.email) {
            return res.status(403).send({ message: "Unauthorized booking" });
        }

        // Find the car in owner's added cars
        let car = null;

        if (ObjectId.isValid(booking.carId)) {
            car = await addCarCollection.findOne({
                _id: new ObjectId(booking.carId)
            });
        }

        const newBooking = {
            ...booking,
            userEmail: req.decoded.email,
            ownerEmail: car?.email || null,
            createdAt: new Date(),
            status: "pending"
        };

        const result = await bookingsCollection.insertOne(newBooking);

        // Update booking count if car exists in explore collection
        if (ObjectId.isValid(booking.carId)) {
            await exploreCarCollection.updateOne(
                { _id: new ObjectId(booking.carId) },
                { $inc: { booking_count: 1 } }
            );
        }

        res.send({
            success: true,
            message: "Booking created successfully",
            insertedId: result.insertedId
        });

    } catch (error) {
        console.error("Booking error:", error);
        res.status(500).send({ message: "Booking failed" });
    }
});


app.post("/create-checkout-session", verifyToken, async (req, res) => {
    let bookingId = null;

    try {
        const { carId, startDate, endDate, driverNeeded, specialNote } = req.body;

        // Validate car ID
        if (!ObjectId.isValid(carId)) {
            return res.status(400).send({
                message: "Invalid car ID"
            });
        }

        // Find car
        const car = await exploreCarCollection.findOne({
            _id: new ObjectId(carId)
        });

        if (!car) {
            return res.status(404).send({
                message: "Car not found"
            });
        }

        // Validate date format
        const isValidDate = (date) => {
            if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
                return false;
            }

            const parsed = new Date(`${date}T00:00:00.000Z`);

            return (
                Number.isFinite(parsed.getTime()) &&
                parsed.toISOString().slice(0, 10) === date
            );
        };

        const today = new Date().toISOString().slice(0, 10);

        if (
            !isValidDate(startDate) ||
            !isValidDate(endDate) ||
            startDate < today ||
            endDate <= startDate
        ) {
            return res.status(400).send({
                message: "Please select valid rental dates"
            });
        }

        // Check date-based availability
        // Pending bookings reserve dates for 30 minutes.
        const pendingCutoff = new Date(Date.now() - 30 * 60 * 1000);

        const overlappingBooking = await bookingsCollection.findOne({
            carId: carId,

            // End date is the return date.
            // Another booking can start on the same return date.
            startDate: { $lt: endDate },
            endDate: { $gt: startDate },

            $or: [
                {
                    status: "confirmed"
                },
                {
                    status: "pending",
                    createdAt: { $gte: pendingCutoff }
                }
            ]
        });

        if (overlappingBooking) {
            return res.status(409).send({
                message: "This car is already booked for the selected dates. Please choose different dates."
            });
        }

        // Calculate rental price
        const start = new Date(`${startDate}T00:00:00.000Z`).getTime();
        const end = new Date(`${endDate}T00:00:00.000Z`).getTime();

        const totalDays = Math.ceil((end - start) / 86400000);
        const pricePerDay = Number(car.pricePerDay);

        if (!Number.isFinite(pricePerDay) || pricePerDay <= 0) {
            return res.status(400).send({
                message: "Invalid car price"
            });
        }

        const totalPrice = totalDays * pricePerDay;

        // Create pending booking
        const booking = {
            carId,
            carBrand: car.brand || car.name || "N/A",
            carImage: car.imageUrl || car.image || "",
            pricePerDay,
            totalDays,
            totalPrice,
            startDate,
            endDate,
            userEmail: req.decoded.email,
            driverNeeded: Boolean(driverNeeded),
            specialNote: specialNote || "",
            status: "pending",
            paymentStatus: "pending",
            createdAt: new Date()
        };

        const bookingResult = await bookingsCollection.insertOne(booking);
        bookingId = bookingResult.insertedId;

        // Create Stripe Checkout Session
        const session = await stripe.checkout.sessions.create({
           allowed_payment_method_types: ["card"],
            mode: "payment",

            // Checkout expires after 30 minutes
            expires_at: Math.floor(Date.now() / 1000) + (30 * 60),

            line_items: [
                {
                    price_data: {
                        currency: "usd",
                        product_data: {
                            name: `${booking.carBrand} Rental`,
                            description: `${totalDays} day(s) car rental`
                        },
                        unit_amount: Math.round(totalPrice * 100)
                    },
                    quantity: 1
                }
            ],

            metadata: {
                bookingId: bookingId.toString()
            },

            success_url: `${process.env.CLIENT_URL}/payment-success?session_id={CHECKOUT_SESSION_ID}`,

            cancel_url: `${process.env.CLIENT_URL}/payment-cancel?bookingId=${bookingId}`
        });

        // Save Stripe session ID
        await bookingsCollection.updateOne(
            { _id: bookingId },
            {
                $set: {
                    stripeSessionId: session.id
                }
            }
        );

        res.send({
            success: true,
            url: session.url
        });

    } catch (error) {
        console.error("Stripe Checkout Error:", error);

        // If checkout creation fails, release the pending reservation
        if (bookingId) {
            await bookingsCollection.updateOne(
                { _id: bookingId },
                {
                    $set: {
                        status: "cancelled",
                        paymentStatus: "failed"
                    }
                }
            );
        }

        res.status(500).send({
            message: "Unable to create checkout session"
        });
    }
});

app.post("/verify-payment", verifyToken, async (req, res) => {
    try {
        const { sessionId } = req.body;

        if (!sessionId) {
            return res.status(400).send({
                message: "Session ID is required"
            });
        }

        // Retrieve payment session directly from Stripe
        const session = await stripe.checkout.sessions.retrieve(sessionId);

        // Check whether the session belongs to a valid booking
        const bookingId = session.metadata?.bookingId;

        if (!bookingId || !ObjectId.isValid(bookingId)) {
            return res.status(400).send({
                message: "Invalid booking information"
            });
        }

        const booking = await bookingsCollection.findOne({
            _id: new ObjectId(bookingId),
            userEmail: req.decoded.email,
            stripeSessionId: session.id
        });

        if (!booking) {
            return res.status(404).send({
                message: "Booking not found"
            });
        }

        // Verify actual payment status and amount
        if (
            session.payment_status !== "paid" ||
            session.mode !== "payment" ||
            session.currency !== "usd" ||
            session.amount_total !== Math.round(booking.totalPrice * 100)
        ) {
            return res.status(400).send({
                message: "Payment has not been completed"
            });
        }

        // Update booking only once
        const result = await bookingsCollection.updateOne(
            {
                _id: booking._id,
                stripeSessionId: session.id,
                status: "pending",
                paymentStatus: "pending"
            },
            {
                $set: {
                    status: "confirmed",
                    paymentStatus: "paid",
                    paymentIntentId:
                        typeof session.payment_intent === "string"
                            ? session.payment_intent
                            : session.payment_intent?.id || null,
                    paidAt: new Date()
                }
            }
        );

        // Support repeated verification requests
        if (result.matchedCount === 0) {
            const updatedBooking = await bookingsCollection.findOne({
                _id: booking._id
            });

            if (
                updatedBooking?.status === "confirmed" &&
                updatedBooking?.paymentStatus === "paid"
            ) {
                return res.send({
                    success: true,
                    message: "Payment already verified"
                });
            }

            return res.status(409).send({
                message: "Booking could not be confirmed"
            });
        }

        res.send({
            success: true,
            message: "Payment verified successfully"
        });

    } catch (error) {
        console.error("Payment Verification Error:", error);

        res.status(500).send({
            message: "Payment verification failed"
        });
    }
});



app.get('/bookings', verifyToken, async (req, res) => {
    try {
        const email = req.decoded.email;

        const query = { userEmail: email };
        const result = await bookingsCollection.find(query).toArray();

        res.send(result);

    } catch (error) {
        console.error("GET BOOKINGS ERROR:", error);

        res.status(500).send({
            message: "Failed to fetch bookings",
            error: error.message
        });
    }
});

// Get all bookings for logged-in owner
app.get("/owner/bookings", verifyToken, verifyOwner, async (req, res) => {
    try {
        const ownerEmail = req.decoded.email;

        const bookings = await bookingsCollection
            .find({ ownerEmail: ownerEmail })
            .sort({ createdAt: -1 })
            .toArray();

        res.send(bookings);
    } catch (error) {
        console.error("Owner bookings error:", error);
        res.status(500).send({ message: "Failed to fetch owner bookings" });
    }
});

// Update booking status by owner
app.patch("/owner/bookings/:id", verifyToken, verifyOwner, async (req, res) => {
    try {
        const { id } = req.params;
        const { status } = req.body;

        if (!ObjectId.isValid(id)) {
            return res.status(400).send({ message: "Invalid booking ID" });
        }

        if (!["confirmed", "cancelled"].includes(status)) {
            return res.status(400).send({ message: "Invalid booking status" });
        }

        const result = await bookingsCollection.updateOne(
            {
                _id: new ObjectId(id),
                ownerEmail: req.decoded.email
            },
            {
                $set: { status: status }
            }
        );

        if (result.matchedCount === 0) {
            return res.status(404).send({
                message: "Booking not found or unauthorized"
            });
        }

        res.send({
            success: true,
            message: "Booking status updated"
        });

    } catch (error) {
        console.error("Status update error:", error);
        res.status(500).send({ message: "Failed to update booking" });
    }
});


if (process.env.NODE_ENV !== 'production') {
    app.listen(PORT, () => {
        console.log(`Server running on port ${PORT}`);
    });
}


module.exports = app;