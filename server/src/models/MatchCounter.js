import mongoose from 'mongoose';
const counterSchema = new mongoose.Schema({matchId:{type:String,required:true,unique:true},seq:{type:Number,default:0,required:true}},{versionKey:false});
export const MatchCounter=mongoose.model('MatchCounter',counterSchema);
