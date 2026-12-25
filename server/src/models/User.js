import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
const userSchema = new mongoose.Schema({
  email: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 254 },
  name: { type: String, required: true, trim: true, minlength: 2, maxlength: 60 },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ['fan', 'admin'], default: 'fan', required: true }
}, { timestamps: true });
userSchema.methods.setPassword = async function (password) { this.passwordHash = await bcrypt.hash(password, 12); };
userSchema.methods.verifyPassword = function (password) { return bcrypt.compare(password, this.passwordHash); };
userSchema.methods.toSafeJSON = function () { return { id: this.id, email: this.email, name: this.name, role: this.role }; };
export const User = mongoose.model('User', userSchema);
